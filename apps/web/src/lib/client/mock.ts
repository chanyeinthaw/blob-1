import {
  type AgentModels,
  type AgentSummary,
  type ChatMessage,
  type ModelInfo,
  type PluginStatus,
  type ProviderApi,
  type ReplyPayload,
  type RequestPayload,
  type RequestType,
  type ServerPushFrame,
  type Slot,
  WebApiRpc,
  type WebApiRpcs,
} from '@blob-1/contracts'
import { Clock, Duration, Effect, Layer, Predicate, PubSub, Random, Ref, Stream } from 'effect'
import { RpcClient, RpcServer } from 'effect/rpc'
import type { FromServer } from 'effect/rpc/RpcMessage'

import { ApiError, Transport, rpcRequest, rpcRequesters } from './api.ts'

type ProviderRecord = Readonly<{
  id: string
  api: ProviderApi
  baseUrl: string
  apiKey: string | null
  models: ReadonlyArray<ModelInfo>
}>

type PluginAgentRecord = Readonly<{
  agentId: string
  enabled: boolean
  status: PluginStatus
  error: string | null
}>

type PluginRecord = Readonly<{
  name: string
  currentVersion: number
  versions: ReadonlyArray<{ readonly version: number; readonly createdAt: number }>
  agents: ReadonlyArray<PluginAgentRecord>
}>

type ChatRecord = Readonly<{
  agentId: string
  nextId: number
  messages: ReadonlyArray<ChatMessage>
  working: boolean
  typingUntil: number | null
}>

type MockRoot = Readonly<{
  agents: ReadonlyArray<AgentSummary>
  providers: ReadonlyArray<ProviderRecord>
  roles: ReadonlyArray<AgentModels>
  plugins: ReadonlyArray<PluginRecord>
  chats: ReadonlyArray<ChatRecord>
}>

type MockStore = Readonly<{
  root: Ref.Ref<MockRoot>
  events: PubSub.PubSub<ServerPushFrame>
}>

const nowSeconds = Effect.map(Clock.currentTimeMillis, millis => Math.floor(millis / 1000))

const validHttpUrl = (value: string) => {
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.host !== ''
  } catch {
    return false
  }
}

const isCloudflareAiUrl = (baseUrl: string) => {
  try {
    const url = new URL(baseUrl.trim())
    const path = url.pathname.replace(/\/+$/, '').toLowerCase()
    return (
      url.hostname.toLowerCase() === 'api.cloudflare.com' &&
      path.startsWith('/client/v4/accounts/') &&
      path.endsWith('/ai/run')
    )
  } catch {
    return false
  }
}

const cloudflareDecisionModels = () =>
  [
    { id: '@cf/cloudflare/clef-flash', contextWindow: 24_576 },
    { id: '@cf/cloudflare/clef', contextWindow: 65_536 },
  ] as const

const explicitModelIds = (payload: RequestPayload<'providers.add'>) =>
  (payload.models ?? []).map(model => model.trim()).filter(model => model !== '')

const seedRoot = (now: number) => {
  const createdAt = now - 86_400
  const root: MockRoot = {
    agents: [{ id: 'default', name: 'Blob-1', createdAt, busy: false }],
    providers: [
      {
        id: 'local',
        api: 'responses' as const,
        baseUrl: 'http://127.0.0.1:8320/v1',
        apiKey: 'mock-key',
        models: [
          { id: 'gpt-6.1-terra', context: 1_050_000, limit: null, images: true, enabled: true },
          { id: 'gpt-6-luna', context: 1_050_000, limit: null, images: true, enabled: true },
          { id: 'gpt-6-luna-fast', context: 256_000, limit: null, images: false, enabled: false },
        ],
      },
    ],
    roles: [
      {
        agentId: 'default',
        main: { provider: 'local', model: 'gpt-6.1-terra', reasoning: 'medium' as const },
        compaction: { provider: 'local', model: 'gpt-6-luna', reasoning: 'medium' as const },
        utility: { provider: 'local', model: 'gpt-6-luna', reasoning: 'low' as const },
        decision: null,
      },
    ],
    plugins: [
      {
        name: 'discord',
        currentVersion: 3,
        versions: [
          { version: 1, createdAt: createdAt - 5000 },
          { version: 2, createdAt: createdAt - 2400 },
          { version: 3, createdAt: createdAt - 600 },
        ],
        agents: [{ agentId: 'default', enabled: true, status: 'running' as const, error: null }],
      },
      {
        name: 'github',
        currentVersion: 2,
        versions: [
          { version: 1, createdAt: createdAt - 4000 },
          { version: 2, createdAt: createdAt - 900 },
        ],
        agents: [{ agentId: 'default', enabled: false, status: 'stopped' as const, error: null }],
      },
    ],
    chats: [
      {
        agentId: 'default',
        nextId: 2,
        messages: [
          {
            id: 1,
            bot: true,
            text: 'Hello. Configure me here, or just tell me what you need.',
            createdAt,
          },
        ],
        working: false,
        typingUntil: null,
      },
    ],
  }
  return root
}

const agentsReply = (root: MockRoot) => root.agents

const providersReply = (root: MockRoot) =>
  root.providers.map(provider => ({
    id: provider.id,
    api: provider.api,
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey === null ? ('missing' as const) : ('set' as const),
    modelCount: provider.models.length,
  }))

const catalogReply = (root: MockRoot) => ({
  providers: root.providers.map(provider => ({
    id: provider.id,
    api: provider.api,
    models: provider.models,
  })),
})

const emptyRoles = (agentId: string) => ({
  agentId,
  main: null,
  compaction: null,
  utility: null,
  decision: null,
})

const rolesReply = (root: MockRoot, agentId: string) =>
  root.roles.find(entry => entry.agentId === agentId) ?? emptyRoles(agentId)

const pluginsReply = (root: MockRoot, agentId: string) =>
  root.plugins.map(plugin => {
    const agent = plugin.agents.find(entry => entry.agentId === agentId)
    return {
      name: plugin.name,
      currentVersion: plugin.currentVersion,
      versions: plugin.versions,
      enabled: agent?.enabled ?? false,
      status: agent?.status ?? 'stopped',
      error: agent?.error ?? null,
      ui: null,
    }
  })

const CHAT_PAGE = 50

const chatReply = (root: MockRoot, agentId: string, before: number | null) => {
  const chat = root.chats.find(entry => entry.agentId === agentId)
  const all = chat?.messages ?? []
  const older = before === null ? all : all.filter(message => message.id < before)
  return {
    messages: older.slice(-CHAT_PAGE),
    hasMore: older.length > CHAT_PAGE,
    working: chat?.working ?? false,
    typingUntil: chat?.typingUntil ?? null,
  }
}

const requireAgent = (root: MockRoot, agentId: string) => {
  const agent = root.agents.find(entry => entry.id === agentId)
  return agent === undefined ? Effect.fail(`Unknown agent ${agentId}`) : Effect.succeed(agent)
}

const updateAgent = (
  root: MockRoot,
  agentId: string,
  update: (agent: AgentSummary) => AgentSummary,
) => ({
  ...root,
  agents: root.agents.map(agent => (agent.id === agentId ? update(agent) : agent)),
})

const updateChat = (root: MockRoot, agentId: string, update: (chat: ChatRecord) => ChatRecord) => ({
  ...root,
  chats: root.chats.map(chat => (chat.agentId === agentId ? update(chat) : chat)),
})

const updateRoles = (root: MockRoot, nextRoles: AgentModels) => ({
  ...root,
  roles: root.roles.some(entry => entry.agentId === nextRoles.agentId)
    ? root.roles.map(entry => (entry.agentId === nextRoles.agentId ? nextRoles : entry))
    : [...root.roles, nextRoles],
})

const hasModel = (root: MockRoot, providerId: string, modelId: string) =>
  root.providers.some(
    provider => provider.id === providerId && provider.models.some(model => model.id === modelId),
  )

const validateSlot = (root: MockRoot, slot: Slot | null) =>
  slot === null || hasModel(root, slot.provider, slot.model)
    ? Effect.succeed(slot)
    : Effect.fail(`Unknown model ${slot.provider}/${slot.model}`)

const validateDecisionSlot = (
  root: MockRoot,
  slot: { readonly provider: string; readonly model: string } | null,
) => {
  if (slot === null) return Effect.succeed(slot)
  const provider = root.providers.find(entry => entry.id === slot.provider)
  if (provider?.api !== 'decision')
    return Effect.fail('Only decision providers can use the decision role')
  return hasModel(root, slot.provider, slot.model)
    ? Effect.succeed(slot)
    : Effect.fail(`Unknown model ${slot.provider}/${slot.model}`)
}

const publish = (store: MockStore, event: ServerPushFrame) => PubSub.publish(store.events, event)

const agentListHandler = (store: MockStore) => Effect.map(Ref.get(store.root), agentsReply)

const createAgent = Effect.fn('createAgent')(function* (
  payload: RequestPayload<'agents.create'>,
  store: MockStore,
) {
  const id = payload.id.trim()
  const name = payload.name.trim()
  const root = yield* Ref.get(store.root)
  if (id === '' || name === '') return yield* Effect.fail('ID and name are required')
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) {
    return yield* Effect.fail('Use lowercase letters, numbers and dashes for the ID')
  }
  if (root.agents.some(agent => agent.id === id)) {
    return yield* Effect.fail(`Agent ${id} already exists`)
  }
  const next: MockRoot = {
    ...root,
    agents: [...root.agents, { id, name, createdAt: yield* nowSeconds, busy: false }],
    roles: [...root.roles, emptyRoles(id)],
    plugins: root.plugins.map(plugin => ({
      ...plugin,
      agents: [
        ...plugin.agents,
        {
          agentId: id,
          enabled: false,
          status: 'stopped' as const,
          error: null,
        },
      ],
    })),
    chats: [
      ...root.chats,
      { agentId: id, nextId: 1, messages: [], working: false, typingUntil: null },
    ],
  }
  yield* Ref.set(store.root, next)
  return agentsReply(next)
})

const renameAgent = Effect.fn('renameAgent')(function* (
  payload: RequestPayload<'agents.rename'>,
  store: MockStore,
) {
  const name = payload.name.trim()
  if (name === '') return yield* Effect.fail('Name is required')
  const root = yield* Ref.get(store.root)
  yield* requireAgent(root, payload.id)
  const next = updateAgent(root, payload.id, agent => ({ ...agent, name }))
  yield* Ref.set(store.root, next)
  return agentsReply(next)
})

const listProviders = (store: MockStore) => Effect.map(Ref.get(store.root), providersReply)

const newProviderError = (
  payload: RequestPayload<'providers.add'>,
  id: string,
  baseUrl: string,
  root: MockRoot,
) => {
  if (id === '' || baseUrl === '') return 'ID and base URL are required'
  if (id.includes('/')) return "Provider ID cannot contain '/'"
  if (root.providers.some(provider => provider.id === id)) return `Provider ${id} already exists`
  if (!validHttpUrl(baseUrl)) return 'Base URL must be a valid http(s) URL'
  if (
    payload.api === 'decision' &&
    !isCloudflareAiUrl(baseUrl) &&
    explicitModelIds(payload).length === 0
  ) {
    return 'Enter at least one model ID for non-Cloudflare decision endpoints'
  }
  return null
}

const addProvider = Effect.fn('addProvider')(function* (
  payload: RequestPayload<'providers.add'>,
  store: MockStore,
) {
  const id = payload.id.trim()
  let baseUrl = payload.baseUrl.trim()
  if (baseUrl === '' && payload.api === 'opencode-go') {
    baseUrl = 'https://opencode.ai/inference/go'
  }
  const root = yield* Ref.get(store.root)
  const invalid = newProviderError(payload, id, baseUrl, root)
  if (invalid !== null) return yield* Effect.fail(invalid)
  const explicit = explicitModelIds(payload)
  const models: Array<ModelInfo> =
    explicit.length > 0
      ? explicit.map(model => ({
          id: model,
          context: null,
          limit: null,
          images: false,
          enabled: true,
        }))
      : payload.api === 'decision' && isCloudflareAiUrl(baseUrl)
        ? cloudflareDecisionModels().map(model => ({
            id: model.id,
            context: model.contextWindow,
            limit: null,
            images: false,
            enabled: true,
          }))
        : []
  const apiKey = payload.apiKey?.trim() ?? ''
  const next: MockRoot = {
    ...root,
    providers: [
      ...root.providers,
      { id, api: payload.api, baseUrl, apiKey: apiKey === '' ? null : apiKey, models },
    ],
  }
  yield* Ref.set(store.root, next)
  return providersReply(next)
})

const setProviderKey = Effect.fn('setProviderKey')(function* (
  payload: RequestPayload<'providers.setKey'>,
  store: MockStore,
) {
  const root = yield* Ref.get(store.root)
  if (!root.providers.some(provider => provider.id === payload.id)) {
    return yield* Effect.fail(`unknown provider: ${payload.id}`)
  }
  const apiKey = payload.apiKey?.trim() ?? ''
  const next: MockRoot = {
    ...root,
    // oxlint-disable-next-line oxc/no-map-spread -- immutable updates are intentional in mock state
    providers: root.providers.map(provider =>
      provider.id === payload.id
        ? { ...provider, apiKey: apiKey === '' ? null : apiKey }
        : provider,
    ),
  }
  yield* Ref.set(store.root, next)
  return providersReply(next)
})

const compareAgentIds = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0)

const removeProvider = Effect.fn('removeProvider')(function* (
  payload: RequestPayload<'providers.remove'>,
  store: MockStore,
) {
  const root = yield* Ref.get(store.root)
  if (!root.providers.some(provider => provider.id === payload.id)) {
    return yield* Effect.fail(`Unknown provider ${payload.id}`)
  }
  const inUse = root.roles
    .filter(entry =>
      [entry.main, entry.compaction, entry.utility, entry.decision].some(
        slot => slot?.provider === payload.id,
      ),
    )
    .toSorted((left, right) => compareAgentIds(left.agentId, right.agentId))[0]
  if (inUse !== undefined) {
    return yield* Effect.fail(
      `Provider ${payload.id} is used by a model slot on agent '${inUse.agentId}'`,
    )
  }
  const next: MockRoot = {
    ...root,
    providers: root.providers.filter(provider => provider.id !== payload.id),
  }
  yield* Ref.set(store.root, next)
  return providersReply(next)
})

const modelCatalog = (store: MockStore) => Effect.map(Ref.get(store.root), catalogReply)

const roleUse = (entry: AgentModels, provider: string, model: string) => {
  const slots = [
    ['main', entry.main],
    ['compaction', entry.compaction],
    ['utility', entry.utility],
    ['decision', entry.decision],
  ] as const
  for (const [role, slot] of slots) {
    if (slot?.provider === provider && slot.model === model) {
      return { agentId: entry.agentId, role }
    }
  }
  return undefined
}

const setModelEnabled = Effect.fn('setModelEnabled')(function* (
  payload: RequestPayload<'models.setEnabled'>,
  store: MockStore,
) {
  const root = yield* Ref.get(store.root)
  if (!hasModel(root, payload.provider, payload.model)) {
    return yield* Effect.fail('Unknown model')
  }
  if (!payload.enabled) {
    const use = root.roles
      .toSorted((left, right) => compareAgentIds(left.agentId, right.agentId))
      .map(entry => roleUse(entry, payload.provider, payload.model))
      .find(entry => entry !== undefined)
    if (use !== undefined) {
      return yield* Effect.fail(
        `Model ${payload.provider}/${payload.model} is used by agent '${use.agentId}' as its ${use.role} model`,
      )
    }
  }
  const next: MockRoot = {
    ...root,
    // oxlint-disable-next-line oxc/no-map-spread -- immutable updates are intentional in mock state
    providers: root.providers.map(provider =>
      provider.id === payload.provider
        ? {
            ...provider,
            models: provider.models.map(model =>
              model.id === payload.model ? { ...model, enabled: payload.enabled } : model,
            ),
          }
        : provider,
    ),
  }
  yield* Ref.set(store.root, next)
  return catalogReply(next)
})

const getRoles = Effect.fn('getRoles')(function* (
  payload: RequestPayload<'agents.models.get'>,
  store: MockStore,
) {
  const root = yield* Ref.get(store.root)
  yield* requireAgent(root, payload.agentId)
  return rolesReply(root, payload.agentId)
})

const setLlmRole = Effect.fn('setLlmRole')(function* (
  payload: { readonly agentId: string; readonly slot: Slot | null },
  role: 'main' | 'compaction' | 'utility',
  store: MockStore,
) {
  const root = yield* Ref.get(store.root)
  yield* requireAgent(root, payload.agentId)
  const slot = yield* validateSlot(root, payload.slot)
  const nextRoles = { ...rolesReply(root, payload.agentId), [role]: slot }
  const next = updateRoles(root, nextRoles)
  yield* Ref.set(store.root, next)
  return nextRoles
})

const setDecisionRole = Effect.fn('setDecisionRole')(function* (
  payload: RequestPayload<'agents.models.setDecision'>,
  store: MockStore,
) {
  const root = yield* Ref.get(store.root)
  yield* requireAgent(root, payload.agentId)
  const slot = yield* validateDecisionSlot(root, payload.slot)
  const nextRoles = { ...rolesReply(root, payload.agentId), decision: slot }
  const next = updateRoles(root, nextRoles)
  yield* Ref.set(store.root, next)
  return nextRoles
})

const listPlugins = Effect.fn('listPlugins')(function* (
  payload: RequestPayload<'plugins.list'>,
  store: MockStore,
) {
  const root = yield* Ref.get(store.root)
  yield* requireAgent(root, payload.agentId)
  return pluginsReply(root, payload.agentId)
})

const setPluginEnabled = Effect.fn('setPluginEnabled')(function* (
  payload: RequestPayload<'plugins.setEnabled'>,
  store: MockStore,
) {
  const root = yield* Ref.get(store.root)
  yield* requireAgent(root, payload.agentId)
  if (!root.plugins.some(plugin => plugin.name === payload.name)) {
    return yield* Effect.fail(`Unknown plugin ${payload.name}`)
  }
  const next: MockRoot = {
    ...root,
    // oxlint-disable-next-line oxc/no-map-spread -- immutable updates are intentional in mock state
    plugins: root.plugins.map(plugin =>
      plugin.name === payload.name
        ? {
            ...plugin,
            agents: plugin.agents.map(agent =>
              agent.agentId === payload.agentId
                ? {
                    ...agent,
                    enabled: payload.enabled,
                    status: payload.enabled ? ('running' as const) : ('stopped' as const),
                    error: null,
                  }
                : agent,
            ),
          }
        : plugin,
    ),
  }
  yield* Ref.set(store.root, next)
  return pluginsReply(next, payload.agentId)
})

const reloadPlugin = Effect.fn('reloadPlugin')(function* (
  payload: RequestPayload<'plugins.reload'>,
  store: MockStore,
) {
  const root = yield* Ref.get(store.root)
  yield* requireAgent(root, payload.agentId)
  if (!root.plugins.some(plugin => plugin.name === payload.name)) {
    return yield* Effect.fail(`unknown plugin ${payload.name}`)
  }
  return pluginsReply(root, payload.agentId)
})

const rollbackPlugin = Effect.fn('rollbackPlugin')(function* (
  payload: RequestPayload<'plugins.rollback'>,
  store: MockStore,
) {
  const root = yield* Ref.get(store.root)
  yield* requireAgent(root, payload.agentId)
  const plugin = root.plugins.find(entry => entry.name === payload.name)
  if (plugin === undefined) return yield* Effect.fail(`unknown plugin ${payload.name}`)
  if (!plugin.versions.some(version => version.version === payload.version)) {
    return yield* Effect.fail(`unknown version ${payload.version} of ${payload.name}`)
  }
  const next: MockRoot = {
    ...root,
    // oxlint-disable-next-line oxc/no-map-spread -- immutable updates are intentional in mock state
    plugins: root.plugins.map(entry =>
      entry.name === payload.name ? { ...entry, currentVersion: payload.version } : entry,
    ),
  }
  yield* Ref.set(store.root, next)
  return pluginsReply(next, payload.agentId)
})

const history = Effect.fn('history')(function* (
  payload: RequestPayload<'chat.history'>,
  store: MockStore,
) {
  const root = yield* Ref.get(store.root)
  yield* requireAgent(root, payload.agentId)
  return chatReply(root, payload.agentId, payload.before)
})

const appendMessage = (chat: ChatRecord, bot: boolean, text: string, createdAt: number) => {
  const message = { id: chat.nextId, bot, text, createdAt }
  return [
    {
      ...chat,
      nextId: chat.nextId + 1,
      messages: [...chat.messages, message],
    },
    message,
  ] as const
}

const finishMockReply = Effect.fn('finishMockReply')(function* (
  agentId: string,
  text: string,
  store: MockStore,
) {
  const root = yield* Ref.get(store.root)
  const chat = root.chats.find(entry => entry.agentId === agentId)
  if (chat === undefined) return
  const [updatedChat, message] = appendMessage(
    { ...chat, working: false, typingUntil: null },
    true,
    text,
    yield* nowSeconds,
  )
  const next = updateAgent(
    updateChat(root, agentId, () => updatedChat),
    agentId,
    agent => ({ ...agent, busy: false }),
  )
  yield* Ref.set(store.root, next)
  yield* publish(store, { type: 'typing', agentId, typingUntil: null })
  yield* publish(store, { type: 'activity', agentId, state: 'idle' })
  yield* publish(store, { type: 'webMessage', agentId, message })
})

const sendChat = Effect.fn('sendChat')(function* (
  payload: RequestPayload<'chat.send'>,
  store: MockStore,
) {
  const text = payload.text.trim()
  if (text === '') return yield* Effect.fail('Message is required')
  const root = yield* Ref.get(store.root)
  yield* requireAgent(root, payload.agentId)
  const chat = root.chats.find(entry => entry.agentId === payload.agentId)
  if (chat === undefined) return yield* Effect.fail(`Unknown agent ${payload.agentId}`)
  const typingUntil = (yield* nowSeconds) + 8
  const [updatedChat, message] = appendMessage(
    { ...chat, working: true, typingUntil },
    false,
    text,
    yield* nowSeconds,
  )
  const next = updateAgent(
    updateChat(root, payload.agentId, () => updatedChat),
    payload.agentId,
    agent => ({ ...agent, busy: true }),
  )
  yield* Ref.set(store.root, next)
  yield* publish(store, { type: 'webMessage', agentId: payload.agentId, message })
  yield* publish(store, { type: 'typing', agentId: payload.agentId, typingUntil })
  yield* publish(store, { type: 'activity', agentId: payload.agentId, state: 'busy' })
  yield* Effect.forkDetach(
    Effect.sleep(Duration.millis(1200)).pipe(
      Effect.andThen(
        finishMockReply(
          payload.agentId,
          `Mock reply: I received “${text.slice(0, 160)}” and would act on it here.`,
          store,
        ),
      ),
    ),
  )
  return chatReply(next, payload.agentId, null)
})

type RootHandler<K extends RequestType> = (
  payload: RequestPayload<K>,
  store: MockStore,
) => Effect.Effect<ReplyPayload<K>, string>

// oxlint-disable-next-line anti-slop/no-known-value-widening -- the mapped table keeps each handler bound to its request type
const allHandlers: { readonly [K in RequestType]: RootHandler<K> } = {
  'agents.list': (_payload, store) => agentListHandler(store),
  'agents.create': createAgent,
  'agents.rename': renameAgent,
  'providers.list': (_payload, store) => listProviders(store),
  'providers.add': addProvider,
  'providers.setKey': setProviderKey,
  'providers.remove': removeProvider,
  'models.catalog': (_payload, store) => modelCatalog(store),
  'models.setEnabled': setModelEnabled,
  'agents.models.get': getRoles,
  'agents.models.setMain': (payload, store) => setLlmRole(payload, 'main', store),
  'agents.models.setCompaction': (payload, store) => setLlmRole(payload, 'compaction', store),
  'agents.models.setUtility': (payload, store) => setLlmRole(payload, 'utility', store),
  'agents.models.setDecision': setDecisionRole,
  'plugins.list': listPlugins,
  'plugins.setEnabled': setPluginEnabled,
  'plugins.rollback': rollbackPlugin,
  'plugins.reload': reloadPlugin,
  'chat.history': history,
  'chat.send': sendChat,
}

const writeTopics = {
  'agents.list': null,
  'agents.create': 'agents',
  'agents.rename': 'agents',
  'providers.list': null,
  'providers.add': 'providers',
  'providers.setKey': 'providers',
  'providers.remove': 'providers',
  'models.catalog': null,
  'models.setEnabled': 'models',
  'agents.models.get': null,
  'agents.models.setMain': 'models',
  'agents.models.setCompaction': 'models',
  'agents.models.setUtility': 'models',
  'agents.models.setDecision': 'models',
  'plugins.list': null,
  'plugins.setEnabled': 'plugins',
  'plugins.rollback': 'plugins',
  'plugins.reload': 'plugins',
  'chat.history': null,
  'chat.send': null,
} satisfies Record<RequestType, 'agents' | 'providers' | 'models' | 'plugins' | null>

const changeFor = <K extends RequestType>(type: K, payload: RequestPayload<K>) => {
  const topic = writeTopics[type]
  if (topic === null) return null
  const roleOrPluginScoped = type.startsWith('agents.models.') || type.startsWith('plugins.')
  const agentWrite = type === 'agents.create' || type === 'agents.rename'
  const agentId =
    roleOrPluginScoped && 'agentId' in payload
      ? payload.agentId
      : agentWrite && 'id' in payload
        ? payload.id
        : undefined
  return agentId === undefined
    ? { type: 'changed' as const, topic }
    : { type: 'changed' as const, topic, agentId }
}

const ignoreServerMessage = () => Effect.void

const latency = Random.nextIntBetween(80, 220).pipe(
  Effect.flatMap(ms => Effect.sleep(Duration.millis(ms))),
)

export const mockTransport: Layer.Layer<Transport> = Layer.effect(
  Transport,
  Effect.gen(function* () {
    const store: MockStore = {
      root: yield* Ref.make(seedRoot(yield* nowSeconds)),
      events: yield* PubSub.unbounded<ServerPushFrame>(),
    }

    const write = <K extends RequestType, A>(
      type: K,
      payload: RequestPayload<K>,
      effect: Effect.Effect<A, string>,
    ) =>
      Effect.tap(effect, () => {
        const change = changeFor(type, payload)
        return change === null ? Effect.void : publish(store, change)
      })

    const handlers = WebApiRpc.of({
      'agents.list': payload =>
        write('agents.list', payload, allHandlers['agents.list'](payload, store)),
      'agents.create': payload =>
        write('agents.create', payload, allHandlers['agents.create'](payload, store)),
      'agents.rename': payload =>
        write('agents.rename', payload, allHandlers['agents.rename'](payload, store)),
      'providers.list': payload =>
        write('providers.list', payload, allHandlers['providers.list'](payload, store)),
      'providers.add': payload =>
        write('providers.add', payload, allHandlers['providers.add'](payload, store)),
      'providers.setKey': payload =>
        write('providers.setKey', payload, allHandlers['providers.setKey'](payload, store)),
      'providers.remove': payload =>
        write('providers.remove', payload, allHandlers['providers.remove'](payload, store)),
      'models.catalog': payload =>
        write('models.catalog', payload, allHandlers['models.catalog'](payload, store)),
      'models.setEnabled': payload =>
        write('models.setEnabled', payload, allHandlers['models.setEnabled'](payload, store)),
      'agents.models.get': payload =>
        write('agents.models.get', payload, allHandlers['agents.models.get'](payload, store)),
      'agents.models.setMain': payload =>
        write(
          'agents.models.setMain',
          payload,
          allHandlers['agents.models.setMain'](payload, store),
        ),
      'agents.models.setCompaction': payload =>
        write(
          'agents.models.setCompaction',
          payload,
          allHandlers['agents.models.setCompaction'](payload, store),
        ),
      'agents.models.setUtility': payload =>
        write(
          'agents.models.setUtility',
          payload,
          allHandlers['agents.models.setUtility'](payload, store),
        ),
      'agents.models.setDecision': payload =>
        write(
          'agents.models.setDecision',
          payload,
          allHandlers['agents.models.setDecision'](payload, store),
        ),
      'plugins.list': payload =>
        write('plugins.list', payload, allHandlers['plugins.list'](payload, store)),
      'plugins.setEnabled': payload =>
        write('plugins.setEnabled', payload, allHandlers['plugins.setEnabled'](payload, store)),
      'plugins.rollback': payload =>
        write('plugins.rollback', payload, allHandlers['plugins.rollback'](payload, store)),
      'plugins.reload': payload =>
        write('plugins.reload', payload, allHandlers['plugins.reload'](payload, store)),
      'chat.history': payload =>
        write('chat.history', payload, allHandlers['chat.history'](payload, store)),
      'chat.send': payload => write('chat.send', payload, allHandlers['chat.send'](payload, store)),
      'events.subscribe': () => Stream.fromPubSub(store.events),
    })

    let deliver: (message: FromServer<WebApiRpcs>) => Effect.Effect<void> = ignoreServerMessage
    const server = yield* RpcServer.makeNoSerialization(WebApiRpc, {
      onFromServer: response => deliver(response),
    }).pipe(Effect.provide(WebApiRpc.toLayer(handlers)))
    const pair = yield* RpcClient.makeNoSerialization(WebApiRpc, {
      onFromClient: ({ message }) => server.write(0, message),
    })
    deliver = pair.write

    const requesters = rpcRequesters(pair.client)

    return Transport.of({
      request: Effect.fn('Transport.request')(
        <K extends RequestType>(type: K, payload: RequestPayload<K>) =>
          latency.pipe(
            Effect.andThen(rpcRequest(requesters, type, payload)),
            Effect.mapError(
              error =>
                new ApiError({
                  message: Predicate.isString(error) ? error : 'RPC transport closed',
                }),
            ),
          ),
      ),
      status: Stream.make(true),
      unauthorized: Stream.empty,
      events: pair.client['events.subscribe']({}).pipe(Stream.catch(() => Stream.empty)),
    })
  }),
)
