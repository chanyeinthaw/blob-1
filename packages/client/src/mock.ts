import { Array, Duration, Effect, Layer, PubSub, Random, Ref, Schema, Stream, Struct } from 'effect'

import { type DataChange, Transport } from './api.ts'
import { encodeBrowserFrame, parseBrowserFrame } from './browserFrames.ts'
import {
  type BackupConfig,
  type BackupEntry,
  type BackupState,
  type BotBrowser,
  type BotMcpState,
  type BotSkillMode,
  type BotSkillsState,
  type BotSummary,
  type BrowserStatus,
  type BrowserTab,
  type BrowserTabs,
  type CheckinConfig,
  type DecisionSlot,
  Discord,
  type DiscordAccessEffect,
  type DiscordAccessRule,
  type DiscordInteractionMode,
  type DiscordInteractionOverride,
  type DiscordReplyMode,
  type DiscordReplyOverride,
  type EnvironmentInfo,
  type Environments,
  type GeneralSettings,
  type GithubSkillPreview,
  type GithubSkillsPreview,
  Home,
  type Instructions,
  McpServer,
  ModelInfo,
  Models,
  type PendingNode,
  Provider,
  ProviderApi,
  type ReplyFrame,
  type ReplyPayload,
  type RequestFrame,
  type RequestPayload,
  type RequestType,
  type ScheduleItem,
  type ScheduleState,
  type ChatMessage,
  type ChatPage,
  type Secret,
  type SecretRequestLink,
  type SecretsPayload,
  Slot,
  type UsageKindBucket,
  type UsageSummary,
  type WatchItem,
  type Webhook,
  type WebhooksPayload,
  isRequestType,
  requests,
} from '@blob-1/contracts'

type ProviderRecord = Readonly<{
  id: string
  api: ProviderApi
  baseUrl: string
  apiKey: string | null
  models: ReadonlyArray<ModelInfo>
}>

type State = Readonly<{
  instructions: string | null
  autoRespond: boolean
  botEnabled: boolean
  main: Slot
  compaction: Slot | null
  utility: Slot | null
  decision: DecisionSlot | null
  providers: ReadonlyArray<ProviderRecord>
  defaultAccess: DiscordAccessEffect
  accessRules: ReadonlyArray<DiscordAccessRule>
  home: Home
  hasToken: boolean
  interactionModes: ReadonlyArray<DiscordInteractionOverride>
  defaultInteractionMode: DiscordInteractionMode
  replyModes: ReadonlyArray<DiscordReplyOverride>
  defaultReplyMode: DiscordReplyMode
  mcpServers: ReadonlyArray<McpServer>
  timezone: string
  schedules: ReadonlyArray<ScheduleItem>
  nextScheduleId: number
  checkin: CheckinConfig | null
  watches: ReadonlyArray<WatchItem>
  nextWatchId: number
  publicUrl: string | null
  webhooks: ReadonlyArray<Webhook>
  nextWebhookId: number
  secrets: ReadonlyArray<Secret>
  webHome: boolean
  chat: ReadonlyArray<ChatMessage>
}>

const DEFAULT_INSTRUCTIONS = '# Identity\n\nYou are Blob-1'
const REFRESHED_MODEL_COUNT = 49
const NUMERIC_ID = /^\d+$/
const VALID_SECRET_NAME = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/

const seedState = (): State => ({
  instructions: null,
  autoRespond: true,
  botEnabled: true,
  main: { provider: 'cpa1', model: 'gpt-6.1-terra', reasoning: 'medium' },
  compaction: { provider: 'cpa1', model: 'gpt-6-luna', reasoning: 'medium' },
  utility: { provider: 'cpa1', model: 'gpt-6-luna', reasoning: 'low' },
  decision: null,
  providers: [
    {
      id: 'cpa1',
      api: 'responses',
      baseUrl: 'http://127.0.0.1:8320/v1',
      apiKey: 'mock-cpa1-key',
      models: [
        { id: 'gpt-6.1-terra', context: 1050000, limit: 400000, images: true, enabled: true },
        { id: 'gpt-6-luna', context: 1050000, limit: null, images: true, enabled: true },
        { id: 'gpt-6-luna-fast', context: null, limit: null, images: false, enabled: false },
        { id: 'claude-fable-5', context: 1000000, limit: null, images: false, enabled: false },
        { id: 'gpt-5.6-terra', context: 1050000, limit: null, images: false, enabled: false },
      ],
    },
  ],
  defaultAccess: 'block',
  accessRules: [{ userId: '435482941515104257', scope: 'global', scopeId: null, effect: 'allow' }],
  home: { kind: 'none' },
  hasToken: true,
  interactionModes: [],
  defaultInteractionMode: 'auto',
  replyModes: [],
  defaultReplyMode: 'auto',
  mcpServers: [
    {
      id: 'filesystem',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'],
      enabled: true,
      auth: 'none',
      status: 'connected',
      toolCount: 11,
    },
  ],
  timezone: 'Asia/Bangkok',
  schedules: [
    {
      id: 's1',
      text: 'Summarize unread GitHub notifications and PR reviews.',
      kind: 'cron',
      when: '0 9 * * 1-5',
      timezone: 'Asia/Bangkok',
      nextDue: Math.floor(Date.now() / 1000) + 3600,
      target: null,
    },
  ],
  nextScheduleId: 2,
  checkin: {
    every: 1800,
    days: ['mon', 'tue', 'wed', 'thu', 'fri'],
    startHour: 9,
    endHour: 22,
    discordInbox: true,
  },
  watches: [
    {
      id: 'w1',
      text: 'Check if blob-1 release workflow finished.',
      until: Math.floor(Date.now() / 1000) + 86400,
      target: null,
    },
  ],
  nextWatchId: 2,
  publicUrl: 'https://blob.example.com',
  webhooks: [
    {
      id: 'wh1',
      name: 'GitHub deploys',
      token: 'whk_8f3a9c2d1e4b7a6f0d5c8e2a9b1f4c7d',
      enabled: true,
      createdAt: Math.floor(Date.now() / 1000) - 86400 * 12,
      lastTriggeredAt: Math.floor(Date.now() / 1000) - 1420,
    },
    {
      id: 'wh2',
      name: 'Linear triage',
      token: 'whk_3e7b1d9f4a2c8e6b0f5a3d7c9e1b4f8a',
      enabled: false,
      createdAt: Math.floor(Date.now() / 1000) - 86400 * 4,
      lastTriggeredAt: null,
    },
  ],
  nextWebhookId: 3,
  secrets: [],
  webHome: true,
  chat: [],
})

const generalReply = (state: State): GeneralSettings => ({
  autoRespond: state.autoRespond,
  hasUtilityModel: state.utility !== null || state.decision !== null,
  webHome: state.webHome,
})

const CHAT_PAGE = 50

const chatReply = (state: State, before: number | null): ChatPage => {
  const older = before === null ? state.chat : state.chat.filter(message => message.id < before)
  return {
    messages: older.slice(-CHAT_PAGE),
    hasMore: older.length > CHAT_PAGE,
    working: false,
    typingUntil: null,
  }
}

const instructionsReply = (state: State): Instructions => ({
  text: state.instructions ?? DEFAULT_INSTRUCTIONS,
  isDefault: state.instructions === null,
})

const modelsReply = (state: State): Models => ({
  main: state.main,
  compaction: state.compaction,
  utility: state.utility,
  decision: state.decision,
  providers: state.providers.map(provider => ({
    id: provider.id,
    api: provider.api,
    models: provider.models,
  })),
})

const providersReply = (state: State): ReadonlyArray<Provider> =>
  state.providers.map(provider => ({
    id: provider.id,
    api: provider.api,
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey !== null ? 'set' : 'missing',
    modelCount: provider.models.length,
  }))

const scheduleReply = (state: State): ScheduleState => ({
  timezone: state.timezone,
  schedules: state.schedules,
  checkin: state.checkin,
  nextCheckin: state.checkin === null ? null : Math.floor(Date.now() / 1000) + state.checkin.every,
  watches: state.watches,
})

const webhooksReply = (state: State): WebhooksPayload => ({
  publicUrl: state.publicUrl,
  webhooks: state.webhooks,
})

const secretsReply = (state: State): SecretsPayload => ({
  publicUrl: state.publicUrl,
  secrets: state.secrets.toSorted((a, b) => a.name.localeCompare(b.name)),
})

const mergeImportedSecrets = (
  existing: ReadonlyArray<Secret>,
  names: ReadonlyArray<string>,
  now: number,
): ReadonlyArray<Secret> => {
  const incoming = names.map(name => {
    const previous = existing.find(entry => entry.name === name)
    return { name, createdAt: previous?.createdAt ?? now, updatedAt: now }
  })
  return [
    ...existing.map(secret => incoming.find(entry => entry.name === secret.name) ?? secret),
    ...incoming.filter(secret => !existing.some(entry => entry.name === secret.name)),
  ]
}

const usageReply = (days: number): UsageSummary => {
  const safeDays = Math.max(1, Math.min(90, Math.round(days)))
  const scale = safeDays === 1 ? 1 : safeDays <= 7 ? 5.6 : safeDays * 0.72
  const scaled = (value: number) => Math.max(1, Math.round(value * scale))

  const chat: UsageKindBucket = {
    kind: 'chat',
    calls: scaled(14),
    inputTokens: scaled(42_600),
    cachedTokens: scaled(31_400),
    outputTokens: scaled(6_200),
  }
  const task: UsageKindBucket = {
    kind: 'task',
    calls: scaled(9),
    inputTokens: scaled(58_200),
    cachedTokens: scaled(46_800),
    outputTokens: scaled(7_900),
  }
  const utility: UsageKindBucket = {
    kind: 'utility',
    calls: scaled(11),
    inputTokens: scaled(9_400),
    cachedTokens: scaled(3_200),
    outputTokens: scaled(1_350),
  }
  const compaction: UsageKindBucket = {
    kind: 'compaction',
    calls: scaled(2),
    inputTokens: scaled(14_300),
    cachedTokens: scaled(11_100),
    outputTokens: scaled(1_850),
  }
  const byKind = [chat, task, utility, compaction]

  const byModel = [
    {
      provider: 'cpa1',
      model: 'gpt-6.1-terra',
      calls: chat.calls + task.calls,
      inputTokens: chat.inputTokens + task.inputTokens,
      cachedTokens: chat.cachedTokens + task.cachedTokens,
      outputTokens: chat.outputTokens + task.outputTokens,
    },
    {
      provider: 'cpa1',
      model: 'gpt-6-luna',
      calls: utility.calls + compaction.calls,
      inputTokens: utility.inputTokens + compaction.inputTokens,
      cachedTokens: utility.cachedTokens + compaction.cachedTokens,
      outputTokens: utility.outputTokens + compaction.outputTokens,
    },
  ]

  const totals = byKind.reduce(
    (acc, bucket) => ({
      calls: acc.calls + bucket.calls,
      inputTokens: acc.inputTokens + bucket.inputTokens,
      cachedTokens: acc.cachedTokens + bucket.cachedTokens,
      outputTokens: acc.outputTokens + bucket.outputTokens,
    }),
    { calls: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0 },
  )

  const dailyCount = Math.min(safeDays, 30)
  const today = new Date()
  const daily = Array.makeBy(dailyCount, index => {
    const d = new Date(today)
    d.setUTCDate(today.getUTCDate() - (dailyCount - 1 - index))
    const weight = 0.75 + ((index * 17) % 10) / 20
    const denom = dailyCount
    return {
      day: d.toISOString().slice(0, 10),
      calls: Math.max(1, Math.round((totals.calls / denom) * weight)),
      inputTokens: Math.round((totals.inputTokens / denom) * weight),
      cachedTokens: Math.round((totals.cachedTokens / denom) * weight),
      outputTokens: Math.round((totals.outputTokens / denom) * weight),
    }
  })

  return { days: safeDays, totals, byKind, byModel, daily }
}

const makeWebhookToken = (seed: number): string =>
  `whk_${crypto.randomUUID().replaceAll('-', '').slice(0, 28)}${String(seed).padStart(4, '0')}`

const LOCAL_DATETIME = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/

const parseDateInTimeZone = (raw: string, timeZone: string): number | null => {
  const trimmed = raw.trim()
  const localMatch = LOCAL_DATETIME.exec(trimmed)
  if (localMatch === null) {
    const parsed = Date.parse(trimmed)
    return Number.isNaN(parsed) ? null : Math.floor(parsed / 1000)
  }
  const [, y, mo, d, h, mi] = localMatch
  const target = {
    year: Number(y),
    month: Number(mo),
    day: Number(d),
    hour: Number(h),
    minute: Number(mi),
  }
  const targetUtc = Date.UTC(target.year, target.month - 1, target.day, target.hour, target.minute)
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
  const partsAt = (ms: number) => {
    const parts = formatter.formatToParts(new Date(ms))
    const get = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find(part => part.type === type)?.value ?? 0)
    return {
      year: get('year'),
      month: get('month'),
      day: get('day'),
      hour: get('hour') % 24,
      minute: get('minute'),
    }
  }
  const matchesTarget = (ms: number) => {
    const p = partsAt(ms)
    return (
      p.year === target.year &&
      p.month === target.month &&
      p.day === target.day &&
      p.hour === target.hour &&
      p.minute === target.minute
    )
  }
  const offsetAt = (ms: number): number => {
    const p = partsAt(ms)
    const rendered = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute)
    return ms - rendered
  }
  // Probe the zone's actual offsets before and after the target day (handles
  // arbitrary DST shifts, including 2-hour transitions like Antarctica/Troll).
  const candidateOffsets = new Set<number>([
    offsetAt(targetUtc - 86_400_000),
    offsetAt(targetUtc),
    offsetAt(targetUtc + 86_400_000),
  ])
  const matches = new Set<number>()
  for (const offset of candidateOffsets) {
    const candidate = targetUtc + offset
    if (matchesTarget(candidate)) {
      matches.add(candidate)
    }
  }
  // Require exactly one matching UTC instant (rejects both spring-forward gaps
  // and fall-back ambiguous times, matching Rust `LocalResult::Single`).
  if (matches.size !== 1) return null
  const [resolved] = matches
  return resolved === undefined ? null : Math.floor(resolved / 1000)
}

const discordReply = (state: State): Discord => ({
  allowed: state.accessRules
    .filter(rule => rule.userId !== null && rule.scope === 'global' && rule.effect === 'allow')
    .map(rule => rule.userId ?? ''),
  defaultAccess: state.defaultAccess,
  accessRules: state.accessRules,
  home: state.home,
  token: state.hasToken ? 'set' : 'missing',
  connection:
    state.hasToken && state.botEnabled ? { state: 'online', bot: 'Blob-1' } : { state: 'off' },
  interactionModes: state.interactionModes,
  defaultInteractionMode: state.defaultInteractionMode,
  replyModes: state.replyModes,
  defaultReplyMode: state.defaultReplyMode,
})

const setToken = (state: State, token: string): Effect.Effect<State, string> =>
  token.trim() === ''
    ? Effect.fail('Token is required')
    : token.trim().length < 20
      ? Effect.fail('Discord rejected this token')
      : Effect.succeed(Struct.evolve(state, { hasToken: () => true }))

const hasModel = (state: State, providerId: string, modelId: string): boolean =>
  state.providers.some(
    provider => provider.id === providerId && provider.models.some(model => model.id === modelId),
  )

const isCloudflareAiUrl = (baseUrl: string): boolean => {
  try {
    const parsed = new URL(baseUrl.trim())
    const path = parsed.pathname.replace(/\/+$/, '').toLowerCase()
    return (
      parsed.hostname.toLowerCase() === 'api.cloudflare.com' &&
      path.startsWith('/client/v4/accounts/') &&
      path.endsWith('/ai/run')
    )
  } catch {
    return false
  }
}

const cloudflareDecisionModels = (): ReadonlyArray<ModelInfo> => [
  { id: '@cf/cloudflare/clef-flash', context: 24576, limit: null, images: false, enabled: false },
  { id: '@cf/cloudflare/clef', context: 65536, limit: null, images: false, enabled: false },
]

const hasLlmModel = (state: State, provider: string, model: string): boolean => {
  const entry = state.providers.find(p => p.id === provider)
  return (
    entry !== undefined && entry.api !== 'decision' && entry.models.some(info => info.id === model)
  )
}

const hasDecisionModel = (state: State, provider: string, model: string): boolean => {
  const entry = state.providers.find(p => p.id === provider)
  return (
    entry !== undefined && entry.api === 'decision' && entry.models.some(info => info.id === model)
  )
}

const checkSlot = (state: State, slot: Slot | null): Effect.Effect<Slot | null, string> =>
  slot === null || hasLlmModel(state, slot.provider, slot.model)
    ? Effect.succeed(slot)
    : Effect.fail('Unknown LLM model')

const checkDecisionSlot = (
  state: State,
  slot: DecisionSlot | null,
): Effect.Effect<DecisionSlot | null, string> =>
  slot === null || hasDecisionModel(state, slot.provider, slot.model)
    ? Effect.succeed(slot)
    : Effect.fail('Only decision providers can be used in the Decision slot')

const synthesizeModels = (providerId: string): ReadonlyArray<ModelInfo> =>
  Array.makeBy(REFRESHED_MODEL_COUNT, index => ({
    id: `${providerId}-model-${String(index + 1).padStart(2, '0')}`,
    context: null,
    limit: null,
    images: false,
    enabled: false,
  }))

const hasValidAuthority = (authority: string): boolean => {
  const hostPort = authority.slice(authority.indexOf('@') + 1)
  return (
    /^[\x21-\x7e]+$/.test(authority) && !/[\\<>"{}|^`]/.test(authority) && !hostPort.includes('%')
  )
}

const hasValidPathAndQuery = (raw: string): boolean => {
  const q = raw.indexOf('?')
  const path = q === -1 ? raw : raw.slice(0, q)
  const query = q === -1 ? '' : raw.slice(q + 1)
  return !/[<>`]/.test(path) && !/[<>"]/.test(query)
}

const isValidHttpUrl = (baseUrl: string): boolean => {
  if (/[\s\p{Cc}]/u.test(baseUrl)) return false
  const match = /^https?:\/\/([^/?#]+)([^#]*)(?:#.*)?$/i.exec(baseUrl)
  if (
    match === null ||
    !hasValidAuthority(match[1] ?? '') ||
    !hasValidPathAndQuery(match[2] ?? '')
  ) {
    return false
  }
  try {
    const parsed = new URL(baseUrl)
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname !== ''
  } catch {
    return false
  }
}

const resolveInitialModels = (
  api: ProviderApi,
  baseUrl: string,
  models: ReadonlyArray<string> | undefined,
): Effect.Effect<ReadonlyArray<ModelInfo>, string> => {
  if (api !== 'decision') return Effect.succeed([])
  const explicit = (models ?? [])
    .map(modelId => modelId.trim())
    .filter(modelId => modelId !== '')
    .map(modelId => ({ id: modelId, context: null, limit: null, images: false, enabled: false }))
  if (explicit.length > 0) return Effect.succeed(explicit)
  if (isCloudflareAiUrl(baseUrl)) return Effect.succeed(cloudflareDecisionModels())
  return Effect.fail('Enter at least one model ID for non-Cloudflare decision endpoints')
}

const addProvider = (
  state: State,
  payload: RequestPayload<'providers.add'>,
): Effect.Effect<State, string> =>
  Effect.gen(function* () {
    const id = payload.id.trim()
    const baseUrl = payload.baseUrl.trim()
    const apiKey =
      payload.apiKey === null || payload.apiKey.trim() === '' ? null : payload.apiKey.trim()

    if (id === '' || baseUrl === '') {
      return yield* Effect.fail('ID and base URL are required')
    }
    if (id.includes('/')) {
      return yield* Effect.fail("Provider ID cannot contain '/'")
    }
    if (state.providers.some(provider => provider.id === id)) {
      return yield* Effect.fail(`Provider ${id} already exists`)
    }
    if (!isValidHttpUrl(baseUrl)) {
      return yield* Effect.fail('Base URL must be a valid http(s) URL')
    }

    const seededModels = yield* resolveInitialModels(payload.api, baseUrl, payload.models)
    return Struct.evolve(state, {
      providers: providers =>
        Array.append(providers, { id, api: payload.api, baseUrl, apiKey, models: seededModels }),
    })
  })

const setProviderKey = (
  state: State,
  payload: RequestPayload<'providers.setKey'>,
): Effect.Effect<State, string> =>
  Effect.gen(function* () {
    const { id } = payload
    const apiKey =
      payload.apiKey === null || payload.apiKey.trim() === '' ? null : payload.apiKey.trim()
    if (!state.providers.some(provider => provider.id === id)) {
      return yield* Effect.fail(`Unknown provider ${id}`)
    }
    return Struct.evolve(state, {
      providers: providers =>
        providers.map(provider => (provider.id === id ? { ...provider, apiKey } : provider)),
    })
  })

const removeProvider = (state: State, id: string): Effect.Effect<State, string> =>
  Effect.gen(function* () {
    if (!state.providers.some(provider => provider.id === id)) {
      return yield* Effect.fail(`Unknown provider ${id}`)
    }
    const isInUse = [state.main, state.compaction, state.utility, state.decision].some(
      slot => slot?.provider === id,
    )
    if (isInUse) {
      return yield* Effect.fail(`Provider ${id} is used by a model slot`)
    }

    return Struct.evolve(state, {
      providers: providers => Array.filter(providers, provider => provider.id !== id),
    })
  })

const refreshProvider = (state: State, id: string): Effect.Effect<State, string> =>
  Effect.gen(function* () {
    const provider = state.providers.find(entry => entry.id === id)
    if (provider === undefined) {
      return yield* Effect.fail(`Unknown provider ${id}`)
    }

    const models =
      provider.api === 'decision'
        ? isCloudflareAiUrl(provider.baseUrl)
          ? [
              // Like the server's upsert: fresh catalog rows, but flag-table
              // state (enabled/images/limit) survives on models that persist.
              ...cloudflareDecisionModels().map(fresh => {
                const existing = provider.models.find(model => model.id === fresh.id)
                return {
                  id: fresh.id,
                  context: fresh.context,
                  images: existing?.images ?? fresh.images,
                  limit: existing?.limit ?? fresh.limit,
                  enabled: existing?.enabled ?? fresh.enabled,
                }
              }),
              ...provider.models.filter(
                existing => !cloudflareDecisionModels().some(cf => cf.id === existing.id),
              ),
            ]
          : provider.models
        : provider.models.length === 0
          ? synthesizeModels(id)
          : provider.models

    return Struct.evolve(state, {
      providers: providers =>
        providers.map(entry =>
          entry.id === id ? Struct.evolve(entry, { models: () => models }) : entry,
        ),
    })
  })

const allowUser = (state: State, user: string): Effect.Effect<State, string> =>
  Effect.gen(function* () {
    if (!NUMERIC_ID.test(user)) {
      return yield* Effect.fail('User id must be numeric')
    }
    const rule: DiscordAccessRule = {
      userId: user,
      scope: 'global',
      scopeId: null,
      effect: 'allow',
    }
    if (
      state.accessRules.some(
        existing => sameAccessRuleKey(existing, rule) && existing.effect === 'allow',
      )
    ) {
      return yield* Effect.fail('User is already allowed')
    }

    return Struct.evolve(state, {
      accessRules: rules =>
        sortedAccessRules([...rules.filter(existing => !sameAccessRuleKey(existing, rule)), rule]),
    })
  })

const disallowUser = (state: State, user: string): Effect.Effect<State, string> =>
  Effect.gen(function* () {
    if (!NUMERIC_ID.test(user)) {
      return yield* Effect.fail('User id must be numeric')
    }
    const key = { userId: user, scope: 'global' as const, scopeId: null }
    if (
      !state.accessRules.some(
        existing => sameAccessRuleKey(existing, key) && existing.effect === 'allow',
      )
    ) {
      return yield* Effect.fail('User is not allowed')
    }

    return Struct.evolve(state, {
      accessRules: rules =>
        rules.filter(
          existing => !(sameAccessRuleKey(existing, key) && existing.effect === 'allow'),
        ),
    })
  })

const setHome = (state: State, home: Home): Effect.Effect<State, string> =>
  Effect.gen(function* () {
    if (home.kind !== 'none' && !NUMERIC_ID.test(home.kind === 'channel' ? home.id : home.user)) {
      return yield* Effect.fail('Channel and user ids must be numeric')
    }

    return Struct.evolve(state, { home: () => home })
  })

const SNOWFLAKE = /^\d{17,20}$/

const sortedModes = (
  modes: ReadonlyArray<DiscordInteractionOverride>,
): ReadonlyArray<DiscordInteractionOverride> =>
  modes.toSorted(
    (a, b) =>
      a.scope.localeCompare(b.scope) ||
      (a.guildId ?? '').localeCompare(b.guildId ?? '') ||
      a.targetId.localeCompare(b.targetId),
  )

const sameOverrideKey = (
  entry: DiscordInteractionOverride,
  key: {
    readonly scope: DiscordInteractionOverride['scope']
    readonly guildId: string | null
    readonly targetId: string
  },
): boolean =>
  entry.scope === key.scope && entry.guildId === key.guildId && entry.targetId === key.targetId

const setInteractionMode = (
  state: State,
  payload: RequestPayload<'discord.setInteractionMode'>,
): Effect.Effect<State, string> =>
  Effect.gen(function* () {
    if (!SNOWFLAKE.test(payload.targetId)) {
      return yield* Effect.fail('Ids must be 17–20 digits')
    }
    if (payload.scope !== 'user' && payload.guildId !== null) {
      return yield* Effect.fail('A server id applies only to user overrides')
    }
    if (
      payload.scope === 'user' &&
      (payload.guildId === null || !SNOWFLAKE.test(payload.guildId))
    ) {
      return yield* Effect.fail('Server IDs must be 17–20 digits')
    }

    return Struct.evolve(state, {
      interactionModes: modes =>
        sortedModes([...modes.filter(entry => !sameOverrideKey(entry, payload)), payload]),
    })
  })

const clearInteractionMode = (
  state: State,
  payload: RequestPayload<'discord.clearInteractionMode'>,
): Effect.Effect<State, string> =>
  Effect.gen(function* () {
    if (payload.targetId === '') {
      return yield* Effect.fail('Invalid target id')
    }
    if (payload.scope !== 'user' && payload.guildId !== null) {
      return yield* Effect.fail('Invalid payload')
    }

    return Struct.evolve(state, {
      interactionModes: modes => modes.filter(entry => !sameOverrideKey(entry, payload)),
    })
  })

const sortedReplyModes = (
  modes: ReadonlyArray<DiscordReplyOverride>,
): ReadonlyArray<DiscordReplyOverride> =>
  modes.toSorted((a, b) => a.scope.localeCompare(b.scope) || a.targetId.localeCompare(b.targetId))

const sameReplyKey = (
  entry: DiscordReplyOverride,
  key: {
    readonly scope: DiscordReplyOverride['scope']
    readonly targetId: string
  },
): boolean => entry.scope === key.scope && entry.targetId === key.targetId

const setReplyMode = (
  state: State,
  payload: RequestPayload<'discord.setReplyMode'>,
): Effect.Effect<State, string> =>
  Effect.gen(function* () {
    if (!SNOWFLAKE.test(payload.targetId)) {
      return yield* Effect.fail('Ids must be 17–20 digits')
    }

    return Struct.evolve(state, {
      replyModes: modes =>
        sortedReplyModes([...modes.filter(entry => !sameReplyKey(entry, payload)), payload]),
    })
  })

const clearReplyMode = (
  state: State,
  payload: RequestPayload<'discord.clearReplyMode'>,
): Effect.Effect<State, string> =>
  Effect.gen(function* () {
    if (!SNOWFLAKE.test(payload.targetId)) {
      return yield* Effect.fail('Ids must be 17–20 digits')
    }

    return Struct.evolve(state, {
      replyModes: modes => modes.filter(entry => !sameReplyKey(entry, payload)),
    })
  })

const accessScopeOrder = { channel: 0, server: 1, global: 2 } as const

const sortedAccessRules = (
  rules: ReadonlyArray<DiscordAccessRule>,
): ReadonlyArray<DiscordAccessRule> =>
  rules.toSorted(
    (a, b) =>
      Number(a.userId === null) - Number(b.userId === null) ||
      accessScopeOrder[a.scope] - accessScopeOrder[b.scope] ||
      (a.userId ?? '').localeCompare(b.userId ?? '') ||
      (a.scopeId ?? '').localeCompare(b.scopeId ?? ''),
  )

const sameAccessRuleKey = (
  rule: DiscordAccessRule,
  key: {
    readonly userId: string | null
    readonly scope: DiscordAccessRule['scope']
    readonly scopeId: string | null
  },
): boolean => rule.userId === key.userId && rule.scope === key.scope && rule.scopeId === key.scopeId

const setAccessRule = (
  state: State,
  payload: RequestPayload<'discord.setAccessRule'>,
): Effect.Effect<State, string> =>
  Effect.gen(function* () {
    if (payload.userId !== null && !SNOWFLAKE.test(payload.userId)) {
      return yield* Effect.fail('User IDs must be 17–20 digits')
    }
    if (payload.scope === 'global') {
      if (payload.userId === null || payload.scopeId !== null) {
        return yield* Effect.fail('Global access rules require a user and no scope id')
      }
    }
    if (
      payload.scope === 'server' &&
      (payload.scopeId === null || !SNOWFLAKE.test(payload.scopeId))
    ) {
      return yield* Effect.fail('Server IDs must be 17–20 digits')
    }
    if (
      payload.scope === 'channel' &&
      (payload.scopeId === null || !SNOWFLAKE.test(payload.scopeId))
    ) {
      return yield* Effect.fail('Channel IDs must be 17–20 digits')
    }

    return Struct.evolve(state, {
      accessRules: rules =>
        sortedAccessRules([...rules.filter(rule => !sameAccessRuleKey(rule, payload)), payload]),
    })
  })

const removeAccessRule = (
  state: State,
  payload: RequestPayload<'discord.removeAccessRule'>,
): Effect.Effect<State, string> =>
  Effect.gen(function* () {
    if (payload.userId === '') {
      return yield* Effect.fail('Invalid user id')
    }
    if (payload.scope === 'global' && (payload.userId === null || payload.scopeId !== null)) {
      return yield* Effect.fail('Invalid payload')
    }
    if (payload.scope !== 'global' && (payload.scopeId === null || payload.scopeId === '')) {
      return yield* Effect.fail('Invalid scope id')
    }

    return Struct.evolve(state, {
      accessRules: rules => rules.filter(rule => !sameAccessRuleKey(rule, payload)),
    })
  })

const MCP_ID = /^[a-z0-9-]+$/

const addMcpServer = (
  state: State,
  payload: RequestPayload<'mcp.add'>,
): Effect.Effect<State, string> =>
  Effect.gen(function* () {
    const { id } = payload
    if (!MCP_ID.test(id)) {
      return yield* Effect.fail('Invalid id: use lowercase letters, digits and -')
    }
    if (state.mcpServers.some(server => server.id === id)) {
      return yield* Effect.fail(`MCP server ${id} already exists`)
    }
    const detail = payload.transport === 'stdio' ? payload.command : payload.url
    if (detail.trim() === '') {
      return yield* Effect.fail(
        payload.transport === 'stdio' ? 'Command is required' : 'URL is required',
      )
    }

    const server: McpServer =
      payload.transport === 'stdio'
        ? {
            id,
            transport: 'stdio',
            command: payload.command,
            args: payload.args ?? [],
            enabled: true,
            auth: 'none',
            status: 'idle',
          }
        : {
            id,
            transport: 'http',
            url: payload.url,
            enabled: true,
            auth: 'oauth',
            status: 'needs-login',
          }

    return Struct.evolve(state, {
      mcpServers: servers => Array.append(servers, server),
    })
  })

const transition = (
  state: Ref.Ref<State>,
  step: (current: State) => Effect.Effect<State, string>,
): Effect.Effect<State, string> =>
  Ref.get(state).pipe(
    Effect.flatMap(step),
    Effect.tap(next => Ref.set(state, next)),
  )

const DEFAULT_BOT_ID = 'default'
const VALID_BOT_ID = /^[a-z0-9][a-z0-9-]{0,31}$/
const VALID_BROWSER_PROFILE = /^[a-z0-9][a-z0-9-]{0,63}$/

type SkillInfo = Readonly<{
  name: string
  description: string
}>

const seedManagedSkills: ReadonlyArray<SkillInfo> = [
  {
    name: 'github-review',
    description: 'Review a pull request and report focused findings.',
  },
  {
    name: 'release-summary',
    description: 'Summarize merged changes into release notes.',
  },
]

const seedDetectedSkills: ReadonlyArray<SkillInfo> = [
  {
    name: 'deploy-watch',
    description: 'Check deployment status and surface failures.',
  },
  {
    name: 'linear-triage',
    description: 'Triage incoming Linear issues by urgency and owner.',
  },
]

const MOCK_GITHUB_COMMIT = '8f3a9c2d1e4b7a6f0d5c8e2a9b1f4c7d3e7b1d9f'

const githubSkillSamples: ReadonlyArray<GithubSkillPreview> = [
  {
    folder: 'skills/github-review',
    name: 'github-review',
    description: 'Review a pull request and report focused findings.',
    files: 3,
    bytes: 18_420,
    conflict: 'managed',
  },
  {
    folder: 'skills/deploy-watch',
    name: 'deploy-watch',
    description: 'Check deployment status and surface failures.',
    files: 2,
    bytes: 9_870,
    conflict: 'detected',
  },
  {
    folder: 'skills/repo-map',
    name: 'repo-map',
    description: 'Build a concise map of repository ownership and entry points.',
    files: 4,
    bytes: 22_310,
    conflict: null,
  },
  {
    folder: 'skills/web-research',
    name: 'web-research',
    description: 'Research a topic against primary sources and cite them.',
    files: 2,
    bytes: 11_540,
    conflict: null,
  },
  {
    folder: 'skills/incident-review',
    name: 'incident-review',
    description: 'Turn an incident timeline into follow-up actions.',
    files: 3,
    bytes: 14_080,
    conflict: null,
  },
]

const githubRepoFromUrl = (raw: string): string | null => {
  try {
    const url = new URL(raw)
    if (url.hostname !== 'github.com') return null
    const [owner, repo] = url.pathname.split('/').filter(part => part !== '')
    return owner === undefined || repo === undefined ? 'owner/repo' : `${owner}/${repo}`
  } catch {
    return null
  }
}

type MockBrowserTab = Omit<BrowserTab, 'watching'> &
  Readonly<{
    viewportWidth: number
    viewportHeight: number
  }>

const seedBrowserTabs = (profile: string): ReadonlyArray<MockBrowserTab> => [
  {
    tab: 'tab-kept',
    profile,
    url: 'https://example.com/',
    title: 'Example Domain',
    kept: true,
    task: null,
    control: 'unclaimed',
    generation: 0,
    viewportWidth: 1280,
    viewportHeight: 800,
  },
  {
    tab: 'tab-task',
    profile,
    url: 'https://github.com/cognition/blob-1',
    title: 'blob-1 repository',
    kept: false,
    task: 'task-42',
    control: 'agent',
    generation: 0,
    viewportWidth: 1280,
    viewportHeight: 800,
  },
]

type BotRecord = Readonly<{
  id: string
  name: string
  enabled: boolean
  createdAt: number
  generation: number
  disabledMcp: ReadonlyArray<string>
  browserProfile: string | null
  browserTabs: ReadonlyArray<MockBrowserTab>
  managedSkills: ReadonlyArray<SkillInfo>
  detectedSkills: ReadonlyArray<SkillInfo>
  skillModes: Readonly<Record<string, BotSkillMode>>
  /** 'local' or the name of a remote execution environment. */
  environment: string
  state: State
}>

/** EnvironmentInfo plus the node's hostname so a revoked node can return to pending. */
type EnvironmentRecord = EnvironmentInfo & Readonly<{ hostname: string }>

/** Stored S3 credentials stay server-side; replies only expose `hasSecretKey`. */
type MockBackupConfig = Readonly<{
  enabled: boolean
  endpoint: string
  region: string
  bucket: string
  prefix: string
  accessKeyId: string
  secretAccessKey: string | null
  pathStyle: boolean
  every: number
  keep: number
}>

type MockBackup = Readonly<{
  config: MockBackupConfig | null
  backups: ReadonlyArray<BackupEntry>
  lastBackupAt: number | null
  lastBackupKey: string | null
  lastBackupSize: number | null
  lastError: string | null
  running: boolean
}>

type MockRoot = Readonly<{
  providers: ReadonlyArray<ProviderRecord>
  mcpServers: ReadonlyArray<McpServer>
  browserProfiles: ReadonlyArray<string>
  bots: ReadonlyArray<BotRecord>
  pendingNodes: ReadonlyArray<PendingNode>
  environments: ReadonlyArray<EnvironmentRecord>
  backup: MockBackup
  /** Monotonic instance id so a recreated slug never reuses a prior generation. */
  nextGeneration: number
}>

const emptyBotState = (name: string, base: State): State => ({
  ...base,
  instructions: `# Identity\n\nYou are ${name}`,
  autoRespond: true,
  main: { provider: '', model: '', reasoning: 'medium' },
  compaction: null,
  utility: null,
  decision: null,
  defaultAccess: 'block',
  accessRules: [],
  home: { kind: 'none' },
  hasToken: false,
  interactionModes: [],
  defaultInteractionMode: 'mention-only',
  replyModes: [],
  defaultReplyMode: 'auto',
  schedules: [],
  nextScheduleId: 1,
  checkin: null,
  watches: [],
  nextWatchId: 1,
  webhooks: [],
  nextWebhookId: 1,
})

const backupKeyStamp = (timestampSecs: number): string =>
  new Date(timestampSecs * 1000)
    .toISOString()
    .replace(/[:.]/g, '-')
    .replace(/-(\d{3})Z$/, 'Z')

const seedBackupEntry = (prefix: string, timestampSecs: number, size: number): BackupEntry => ({
  key: `${prefix}/blob-1-backup-${backupKeyStamp(timestampSecs)}.tar.gz.enc`,
  size,
  lastModified: new Date(timestampSecs * 1000).toISOString(),
})

const seedBackup = (): MockBackup => {
  const now = Math.floor(Date.now() / 1000)
  const prefix = 'blob-1/backups'
  const recent = seedBackupEntry(prefix, now - 3600, 18_442_112)
  const older = seedBackupEntry(prefix, now - 90_000, 17_903_552)
  return {
    config: {
      enabled: true,
      endpoint: 'https://blob1abc123.r2.cloudflarestorage.com',
      region: 'auto',
      bucket: 'blob-1-backups',
      prefix,
      accessKeyId: 'mock-r2-access-key',
      secretAccessKey: 'mock-r2-secret-key',
      pathStyle: false,
      every: 86400,
      keep: 14,
    },
    backups: [recent, older],
    lastBackupAt: now - 3600,
    lastBackupKey: recent.key,
    lastBackupSize: recent.size,
    lastError: null,
    running: false,
  }
}

const seedRoot = (): MockRoot => {
  const initial = seedState()
  return {
    providers: initial.providers,
    mcpServers: initial.mcpServers,
    browserProfiles: ['personal', 'research'],
    bots: [
      {
        id: DEFAULT_BOT_ID,
        name: 'Blob-1',
        enabled: true,
        createdAt: 0,
        generation: 0,
        disabledMcp: [],
        browserProfile: 'personal',
        browserTabs: seedBrowserTabs('personal'),
        managedSkills: seedManagedSkills,
        detectedSkills: seedDetectedSkills,
        skillModes: {},
        environment: 'local',
        state: initial,
      },
    ],
    pendingNodes: [
      {
        nodeId: 'node-a31f',
        hostname: 'build-box-1',
        version: '0.4.2',
        connectedAt: Math.floor(Date.now() / 1000) - 240,
      },
    ],
    environments: [
      {
        name: 'staging',
        nodeId: 'node-b72c',
        hostname: 'gpu-rig-2',
        version: '0.4.2',
        lastSeen: Math.floor(Date.now() / 1000) - 90,
        online: true,
      },
    ],
    backup: seedBackup(),
    nextGeneration: 1,
  }
}

const environmentOnline = (root: MockRoot, name: string): boolean =>
  name === 'local' || (root.environments.find(entry => entry.name === name)?.online ?? false)

const botsReply = (root: MockRoot): ReadonlyArray<BotSummary> =>
  root.bots.map(bot => ({
    id: bot.id,
    name: bot.name,
    enabled: bot.enabled,
    isDefault: bot.id === DEFAULT_BOT_ID,
    createdAt: bot.createdAt,
    generation: bot.generation,
    avatarAt: null,
    mainModel:
      bot.state.main.provider !== '' && bot.state.main.model !== ''
        ? `${bot.state.main.provider}/${bot.state.main.model}`
        : null,
    connection:
      bot.enabled && bot.state.hasToken ? { state: 'online', bot: bot.name } : { state: 'off' },
    environment: bot.environment,
    environmentOnline: environmentOnline(root, bot.environment),
  }))

const environmentsReply = (root: MockRoot): Environments => ({
  pending: root.pendingNodes,
  environments: root.environments.map(record => ({
    name: record.name,
    nodeId: record.nodeId,
    version: record.version,
    lastSeen: record.lastSeen,
    online: record.online,
  })),
})

const botMcpReply = (root: MockRoot, botId: string): Effect.Effect<BotMcpState, string> => {
  const bot = root.bots.find(entry => entry.id === botId)
  if (bot === undefined) return Effect.fail(`Unknown bot ${botId}`)
  return Effect.succeed({
    servers: root.mcpServers.map(server => ({
      id: server.id,
      enabledGlobal: server.enabled,
      enabledForBot: !bot.disabledMcp.includes(server.id),
    })),
  })
}

const browserStatusReply = (root: MockRoot): BrowserStatus => ({
  state: 'ready',
  message: null,
  profiles: root.browserProfiles.map(name => ({
    name,
    bots: root.bots.filter(bot => bot.browserProfile === name).map(bot => bot.id),
  })),
})

const botBrowserReply = (root: MockRoot, botId: string): Effect.Effect<BotBrowser, string> => {
  const bot = root.bots.find(entry => entry.id === botId)
  if (bot === undefined) return Effect.fail(`Unknown bot ${botId}`)
  return Effect.succeed({
    profile: bot.browserProfile,
    profiles: root.browserProfiles,
    state: 'ready',
  })
}

/** Tabs the mock's single socket is watching, for `BrowserTab.watching`. */
const watchedBrowserTabs = new Set<string>()

/** Fails unless the mock socket controls `tabId`. */
const mockControlledTab = (
  rootRef: Ref.Ref<MockRoot>,
  botId: string | undefined,
  botGeneration: number | undefined,
  tabId: string,
) =>
  Effect.gen(function* () {
    const root = yield* Ref.get(rootRef)
    const bot = yield* browserBot(root, botId, botGeneration)
    const tab = bot.browserTabs.find(entry => entry.tab === tabId)
    if (tab === undefined) return yield* Effect.fail(`Unknown browser tab ${tabId}`)
    if (tab.control !== 'you') return yield* Effect.fail('You do not control this tab')
  })

const publicBrowserTab = (tab: MockBrowserTab): BrowserTab => ({
  tab: tab.tab,
  profile: tab.profile,
  url: tab.url,
  title: tab.title,
  kept: tab.kept,
  task: tab.task,
  control: tab.control,
  generation: tab.generation,
  watching: watchedBrowserTabs.has(tab.tab),
})

const browserTabsReply = (bot: BotRecord): BrowserTabs => ({
  state: 'ready',
  tabs: bot.browserTabs.map(publicBrowserTab),
})

const browserBot = (
  root: MockRoot,
  rawBotId: string | undefined,
  botGeneration: number | undefined,
): Effect.Effect<BotRecord, string> => {
  const botId = rawBotId ?? DEFAULT_BOT_ID
  const bot = root.bots.find(entry => entry.id === botId)
  return bot === undefined
    ? Effect.fail(`Unknown bot ${botId}`)
    : checkGeneration(bot, botGeneration).pipe(Effect.as(bot))
}

const updateBrowserTabs = (
  root: MockRoot,
  botId: string,
  update: (tabs: ReadonlyArray<MockBrowserTab>) => ReadonlyArray<MockBrowserTab>,
): MockRoot =>
  Struct.evolve(root, {
    bots: bots =>
      bots.map(bot => (bot.id === botId ? Struct.evolve(bot, { browserTabs: update }) : bot)),
  })

const colorSeed = (text: string): number => {
  let hash = 0
  for (const char of text) hash = (hash * 31 + char.charCodeAt(0)) % 360
  return hash
}

/** Draws a small deterministic page so thumbnails and live frames visibly belong to their tab. */
const paintMockBrowserPage = (
  canvas: HTMLCanvasElement,
  tab: MockBrowserTab,
  sequence: number,
): void => {
  const context = canvas.getContext('2d')
  if (context === null) return
  const { width, height } = canvas
  const hue = colorSeed(tab.tab)
  context.fillStyle = `hsl(${hue} 38% 12%)`
  context.fillRect(0, 0, width, height)
  context.fillStyle = `hsl(${hue} 32% 18%)`
  context.fillRect(0, 0, width, Math.max(34, height * 0.11))
  context.fillStyle = `hsl(${hue} 24% 28%)`
  context.beginPath()
  context.roundRect(width * 0.04, height * 0.035, width * 0.92, Math.max(18, height * 0.045), 8)
  context.fill()
  context.fillStyle = 'white'
  context.font = `${Math.max(11, width / 45)}px sans-serif`
  context.fillText(tab.url, width * 0.06, Math.max(22, height * 0.065), width * 0.86)
  context.font = `600 ${Math.max(24, width / 18)}px sans-serif`
  context.fillText(tab.title, width * 0.08, height * 0.34, width * 0.84)
  context.fillStyle = `hsl(${hue} 62% 52%)`
  context.beginPath()
  context.roundRect(width * 0.08, height * 0.45, width * 0.34, height * 0.12, 10)
  context.fill()
  context.fillStyle = `hsl(${(hue + 70) % 360} 58% 42%)`
  context.beginPath()
  context.roundRect(width * 0.48, height * 0.45, width * 0.42, height * 0.12, 10)
  context.fill()
  context.fillStyle = `hsl(${hue} 32% 24%)`
  for (let row = 0; row < 4; row += 1) {
    context.beginPath()
    context.roundRect(
      width * 0.08,
      height * (0.66 + row * 0.065),
      width * (0.72 - row * 0.09),
      Math.max(5, height * 0.018),
      5,
    )
    context.fill()
  }
  const x = width * (0.78 + Math.sin(sequence / 3) * 0.08)
  const y = height * (0.29 + Math.cos(sequence / 4) * 0.04)
  context.fillStyle = 'white'
  context.beginPath()
  context.arc(x, y, Math.max(5, width / 90), 0, Math.PI * 2)
  context.fill()
}

const mockThumbnail = (tab: MockBrowserTab): string => {
  const canvas = document.createElement('canvas')
  canvas.width = 320
  canvas.height = 200
  paintMockBrowserPage(canvas, tab, 0)
  return canvas.toDataURL('image/jpeg', 0.72).split(',')[1] ?? ''
}

const canvasJpeg = (canvas: HTMLCanvasElement): Promise<ArrayBuffer | null> =>
  new Promise(resolve => {
    canvas.toBlob(
      blob => {
        if (blob === null) {
          resolve(null)
        } else {
          blob.arrayBuffer().then(resolve, () => resolve(null))
        }
      },
      'image/jpeg',
      0.72,
    )
  })

const findMockBrowserTab = (
  root: MockRoot,
  tabId: string,
): { readonly bot: BotRecord; readonly tab: MockBrowserTab } | null => {
  for (const bot of root.bots) {
    const tab = bot.browserTabs.find(entry => entry.tab === tabId)
    if (tab !== undefined) return { bot, tab }
  }
  return null
}

const botSkillsReply = (root: MockRoot, botId: string): Effect.Effect<BotSkillsState, string> => {
  const bot = root.bots.find(entry => entry.id === botId)
  if (bot === undefined) return Effect.fail(`Unknown bot ${botId}`)
  if (!environmentOnline(root, bot.environment)) {
    return Effect.fail(`Environment '${bot.environment}' is offline`)
  }
  const skills: BotSkillsState['skills'] = [
    ...bot.managedSkills.map(skill => ({
      name: skill.name,
      description: skill.description,
      source: 'managed' as const,
      mode: bot.skillModes[skill.name] ?? 'both',
    })),
    ...bot.detectedSkills
      .filter(skill => !bot.managedSkills.some(managed => managed.name === skill.name))
      .map(skill => ({
        name: skill.name,
        description: skill.description,
        source: 'detected' as const,
        mode: bot.skillModes[skill.name] ?? 'both',
      })),
  ].toSorted((a, b) => a.name.localeCompare(b.name))
  return Effect.succeed({ skills })
}

const githubPreviewReply = (
  payload: RequestPayload<'bot.skills.githubPreview'>,
): Effect.Effect<GithubSkillsPreview, string> => {
  const repo = githubRepoFromUrl(payload.url)
  return repo === null
    ? Effect.fail('Not a GitHub URL')
    : Effect.succeed({
        repo,
        commit: MOCK_GITHUB_COMMIT,
        path: payload.path,
        skills: githubSkillSamples,
      })
}

const mergeSkillInfos = (
  managed: ReadonlyArray<SkillInfo>,
  incoming: ReadonlyArray<SkillInfo>,
): ReadonlyArray<SkillInfo> => {
  const kept = managed.map(skill => incoming.find(entry => entry.name === skill.name) ?? skill)
  return [
    ...kept,
    ...incoming.filter(skill => !managed.some(existing => existing.name === skill.name)),
  ]
}

const mergeImportedSkills = (
  managed: ReadonlyArray<SkillInfo>,
  folders: ReadonlyArray<string>,
): ReadonlyArray<SkillInfo> => {
  const incoming = githubSkillSamples
    .filter(skill => folders.includes(skill.folder))
    .map(skill => ({ name: skill.name, description: skill.description }))
  return mergeSkillInfos(managed, incoming)
}

const providerInUseByBot = (root: MockRoot, providerId: string): string | null => {
  for (const bot of root.bots) {
    const s = bot.state
    if (
      s.main.provider === providerId ||
      s.compaction?.provider === providerId ||
      s.utility?.provider === providerId ||
      s.decision?.provider === providerId
    ) {
      return bot.id
    }
  }
  return null
}

const backupConfigReply = (config: MockBackupConfig): BackupConfig => ({
  enabled: config.enabled,
  endpoint: config.endpoint,
  region: config.region,
  bucket: config.bucket,
  prefix: config.prefix,
  accessKeyId: config.accessKeyId,
  hasSecretKey: config.secretAccessKey !== null,
  pathStyle: config.pathStyle,
  every: config.every,
  keep: config.keep,
})

const backupStateReply = (backup: MockBackup): BackupState => ({
  config: backup.config === null ? null : backupConfigReply(backup.config),
  lastBackupAt: backup.lastBackupAt,
  lastBackupKey: backup.lastBackupKey,
  lastBackupSize: backup.lastBackupSize,
  lastError: backup.lastError,
  running: backup.running,
})

const emptyBackup = (): MockBackup => ({
  config: null,
  backups: [],
  lastBackupAt: null,
  lastBackupKey: null,
  lastBackupSize: null,
  lastError: null,
  running: false,
})

const backupPayloadError = (payload: RequestPayload<'backup.save'>): string | null => {
  if (!isValidHttpUrl(payload.endpoint.trim())) {
    return 'Endpoint must be a valid http(s) URL'
  }
  if (payload.bucket.trim() === '') return 'Bucket is required'
  if (payload.accessKeyId.trim() === '') return 'Access key ID is required'
  if (!Number.isFinite(payload.every) || payload.every < 3600) {
    return 'Interval must be at least 1 hour'
  }
  if (!Number.isInteger(payload.keep) || payload.keep < 0) {
    return 'Retention must be a whole number of backups'
  }
  return null
}

const saveBackupConfig = (
  backup: MockBackup,
  payload: RequestPayload<'backup.save'>,
): Effect.Effect<MockBackup, string> =>
  Effect.gen(function* () {
    const error = backupPayloadError(payload)
    if (error !== null) return yield* Effect.fail(error)
    const provided = payload.secretAccessKey
    const secretAccessKey =
      provided === undefined || provided === null || provided.trim() === ''
        ? (backup.config?.secretAccessKey ?? null)
        : provided.trim()
    const config: MockBackupConfig = {
      enabled: payload.enabled,
      endpoint: payload.endpoint.trim(),
      region: payload.region.trim(),
      bucket: payload.bucket.trim(),
      prefix: payload.prefix.trim(),
      accessKeyId: payload.accessKeyId.trim(),
      secretAccessKey,
      pathStyle: payload.pathStyle,
      every: payload.every,
      keep: payload.keep,
    }
    return { ...backup, config }
  })

const runMockBackup = (backup: MockBackup): Effect.Effect<MockBackup, string> =>
  Effect.gen(function* () {
    const config = backup.config
    if (config === null) return yield* Effect.fail('Save a backup configuration first')
    const now = Math.floor(Date.now() / 1000)
    const prefix = config.prefix.trim().replace(/^\/+|\/+$/g, '')
    const name = `blob-1-backup-${backupKeyStamp(now)}.tar.gz.enc`
    const entry: BackupEntry = {
      key: prefix === '' ? name : `${prefix}/${name}`,
      size: yield* Random.nextIntBetween(8_000_000, 64_000_000),
      lastModified: new Date(now * 1000).toISOString(),
    }
    const backups = [entry, ...backup.backups]
    return {
      ...backup,
      backups: config.keep > 0 ? backups.slice(0, config.keep) : backups,
      lastBackupAt: now,
      lastBackupKey: entry.key,
      lastBackupSize: entry.size,
      lastError: null,
      running: false,
    }
  })

type LegacyRequestType = Exclude<
  RequestType,
  | 'bots.list'
  | 'bots.create'
  | 'bots.update'
  | 'bots.remove'
  | 'bots.setEnvironment'
  | 'bot.mcp.get'
  | 'bot.mcp.setEnabled'
  | 'browser.status'
  | 'browser.profiles.add'
  | 'browser.profiles.remove'
  | 'bot.browser.get'
  | 'bot.browser.set'
  | 'browser.tabs'
  | 'browser.thumbnail'
  | 'browser.open'
  | 'browser.keep'
  | 'browser.close'
  | 'browser.watch'
  | 'browser.unwatch'
  | 'browser.ack'
  | 'browser.control.take'
  | 'browser.control.release'
  | 'browser.input'
  | 'browser.resize'
  | 'browser.navigate'
  | 'browser.back'
  | 'browser.forward'
  | 'browser.reload'
  | 'browser.copy'
  | 'bot.skills.list'
  | 'bot.skills.setMode'
  | 'bot.skills.remove'
  | 'bot.skills.githubPreview'
  | 'bot.skills.githubImport'
  | 'bot.skills.importFromBot'
  | 'bot.skills.adopt'
  | 'bot.skills.read'
  | 'secrets.importFromBot'
  | 'environments.list'
  | 'environments.accept'
  | 'environments.remove'
  | 'environments.rename'
  | 'backup.get'
  | 'backup.save'
  | 'backup.clear'
  | 'backup.test'
  | 'backup.run'
  | 'backup.list'
>

type Handler<K extends LegacyRequestType> = (
  payload: RequestPayload<K>,
  state: Ref.Ref<State>,
) => Effect.Effect<ReplyPayload<K>, string>

// oxlint-disable-next-line anti-slop/no-known-value-widening -- the mapped type keeps each handler tied to its request type for generic dispatch
const handlers: { readonly [K in LegacyRequestType]: Handler<K> } = {
  'general.get': (_payload, state) => Ref.get(state).pipe(Effect.map(generalReply)),

  'general.setAutoRespond': ({ enabled }, state) =>
    transition(state, current =>
      Effect.succeed(Struct.evolve(current, { autoRespond: () => enabled })),
    ).pipe(Effect.map(generalReply)),

  'general.setWebHome': ({ enabled }, state) =>
    transition(state, current =>
      Effect.succeed(Struct.evolve(current, { webHome: () => enabled })),
    ).pipe(Effect.map(generalReply)),

  'chat.history': ({ before }, state) =>
    Ref.get(state).pipe(Effect.map(current => chatReply(current, before))),

  // The mock bot echoes each message, so the page has replies to render.
  'chat.send': ({ text }, state) =>
    transition(state, current => {
      if (text.trim() === '') return Effect.fail('Message is empty')
      const now = Math.floor(Date.now() / 1000)
      const next = (current.chat.at(-1)?.id ?? 0) + 1
      return Effect.succeed(
        Struct.evolve(current, {
          chat: list => [
            ...list,
            { id: next, bot: false, text, createdAt: now },
            { id: next + 1, bot: true, text: `You said: **${text}**`, createdAt: now },
          ],
        }),
      )
    }).pipe(Effect.map(current => chatReply(current, null))),

  'instructions.get': (_payload, state) => Ref.get(state).pipe(Effect.map(instructionsReply)),

  'instructions.set': ({ text }, state) =>
    transition(state, current =>
      text.trim() === ''
        ? Effect.fail('Instructions cannot be blank')
        : Effect.succeed(Struct.evolve(current, { instructions: () => text })),
    ).pipe(Effect.map(instructionsReply)),

  'instructions.reset': (_payload, state) =>
    transition(state, current =>
      Effect.succeed(Struct.evolve(current, { instructions: () => null })),
    ).pipe(Effect.map(instructionsReply)),

  'models.get': (_payload, state) => Ref.get(state).pipe(Effect.map(modelsReply)),

  'models.setMain': ({ provider, model, reasoning }, state) =>
    transition(state, current =>
      hasLlmModel(current, provider, model)
        ? Effect.succeed(
            Struct.evolve(current, {
              main: () => ({ provider, model, reasoning }),
            }),
          )
        : Effect.fail('Unknown model'),
    ).pipe(Effect.map(modelsReply)),

  'models.setCompaction': ({ slot }, state) =>
    transition(state, current =>
      checkSlot(current, slot).pipe(
        Effect.map(next => Struct.evolve(current, { compaction: () => next })),
      ),
    ).pipe(Effect.map(modelsReply)),

  'models.setUtility': ({ slot }, state) =>
    transition(state, current =>
      checkSlot(current, slot).pipe(
        Effect.map(next => Struct.evolve(current, { utility: () => next })),
      ),
    ).pipe(Effect.map(modelsReply)),

  'models.setDecision': ({ slot }, state) =>
    transition(state, current =>
      checkDecisionSlot(current, slot).pipe(
        Effect.map(next => Struct.evolve(current, { decision: () => next })),
      ),
    ).pipe(Effect.map(modelsReply)),

  'models.setContextLimit': ({ provider, model, limit }, state) =>
    transition(state, current =>
      limit !== null && (!Number.isInteger(limit) || limit <= 0)
        ? Effect.fail('Context limit must be a positive integer')
        : !hasModel(current, provider, model)
          ? Effect.fail('Unknown model')
          : Effect.succeed(
              Struct.evolve(current, {
                providers: providers =>
                  providers.map(entry =>
                    entry.id === provider
                      ? Struct.evolve(entry, {
                          models: models =>
                            models.map(info =>
                              info.id === model
                                ? Struct.evolve(info, { limit: () => limit })
                                : info,
                            ),
                        })
                      : entry,
                  ),
              }),
            ),
    ).pipe(Effect.map(modelsReply)),

  'models.setImages': ({ provider, model, images }, state) =>
    transition(state, current =>
      hasModel(current, provider, model)
        ? Effect.succeed(
            Struct.evolve(current, {
              providers: providers =>
                providers.map(entry =>
                  entry.id === provider
                    ? Struct.evolve(entry, {
                        models: models =>
                          models.map(entryModel =>
                            entryModel.id === model
                              ? Struct.evolve(entryModel, {
                                  images: () => images,
                                })
                              : entryModel,
                          ),
                      })
                    : entry,
                ),
            }),
          )
        : Effect.fail('Unknown model'),
    ).pipe(Effect.map(modelsReply)),

  'models.setEnabled': ({ provider, model, enabled }, state) =>
    transition(state, current =>
      hasModel(current, provider, model)
        ? Effect.succeed(
            Struct.evolve(current, {
              providers: providers =>
                providers.map(entry =>
                  entry.id === provider
                    ? Struct.evolve(entry, {
                        models: models =>
                          models.map(entryModel =>
                            entryModel.id === model
                              ? Struct.evolve(entryModel, {
                                  enabled: () => enabled,
                                })
                              : entryModel,
                          ),
                      })
                    : entry,
                ),
            }),
          )
        : Effect.fail('Unknown model'),
    ).pipe(Effect.map(modelsReply)),

  'providers.list': (_payload, state) => Ref.get(state).pipe(Effect.map(providersReply)),

  'providers.add': (payload, state) =>
    transition(state, current => addProvider(current, payload)).pipe(Effect.map(providersReply)),

  'providers.setKey': (payload, state) =>
    transition(state, current => setProviderKey(current, payload)).pipe(Effect.map(providersReply)),

  'providers.remove': ({ id }, state) =>
    transition(state, current => removeProvider(current, id)).pipe(Effect.map(providersReply)),

  'providers.refresh': ({ id }, state) =>
    transition(state, current => refreshProvider(current, id)).pipe(Effect.map(providersReply)),

  'discord.get': (_payload, state) => Ref.get(state).pipe(Effect.map(discordReply)),

  'discord.directory': () =>
    Effect.succeed({
      guilds: [
        { id: '928368271290421000', name: 'Blob Lab' },
        { id: '842724454677348000', name: 'Studio' },
      ],
      channels: [
        {
          id: '928368271290421338',
          name: 'server-man',
          server: 'Blob Lab',
          guildId: '928368271290421000',
          kind: 'channel',
        },
        {
          id: '928368271290421339',
          name: 'general',
          server: 'Blob Lab',
          guildId: '928368271290421000',
          kind: 'channel',
        },
        {
          id: '928368271290421340',
          name: 'eng',
          server: 'Blob Lab',
          guildId: '928368271290421000',
          kind: 'channel',
        },
        {
          id: '842724454677348360',
          name: 'announcements',
          server: 'Studio',
          guildId: '842724454677348000',
          kind: 'channel',
        },
      ],
      people: [
        {
          id: '435482941515104257',
          name: 'Chan Nyein Thaw',
          bot: false,
          guilds: ['928368271290421000', '842724454677348000'],
        },
        {
          id: '694730852973805679',
          name: 'Su Hlaing Hnin',
          bot: false,
          guilds: ['928368271290421000'],
        },
        {
          id: '1090496556781809745',
          name: 'Pinn',
          bot: false,
          guilds: ['842724454677348000'],
        },
        {
          id: '118329344729104000',
          name: 'Deploy Bot',
          bot: true,
          guilds: ['928368271290421000'],
        },
      ],
    }),

  'discord.allow': ({ user }, state) =>
    transition(state, current => allowUser(current, user)).pipe(Effect.map(discordReply)),

  'discord.disallow': ({ user }, state) =>
    transition(state, current => disallowUser(current, user)).pipe(Effect.map(discordReply)),

  'discord.setHome': ({ home }, state) =>
    transition(state, current => setHome(current, home)).pipe(Effect.map(discordReply)),

  'discord.setToken': ({ token }, state) =>
    transition(state, current => setToken(current, token)).pipe(Effect.map(discordReply)),

  'discord.clearToken': (_payload, state) =>
    transition(state, current =>
      Effect.succeed(Struct.evolve(current, { hasToken: () => false })),
    ).pipe(Effect.map(discordReply)),

  'discord.setInteractionMode': (payload, state) =>
    transition(state, current => setInteractionMode(current, payload)).pipe(
      Effect.map(discordReply),
    ),

  'discord.clearInteractionMode': (payload, state) =>
    transition(state, current => clearInteractionMode(current, payload)).pipe(
      Effect.map(discordReply),
    ),

  'discord.setDefaultInteractionMode': ({ mode }, state) =>
    transition(state, current =>
      Effect.succeed(Struct.evolve(current, { defaultInteractionMode: () => mode })),
    ).pipe(Effect.map(discordReply)),

  'discord.setReplyMode': (payload, state) =>
    transition(state, current => setReplyMode(current, payload)).pipe(Effect.map(discordReply)),

  'discord.clearReplyMode': (payload, state) =>
    transition(state, current => clearReplyMode(current, payload)).pipe(Effect.map(discordReply)),

  'discord.setDefaultReplyMode': ({ mode }, state) =>
    transition(state, current =>
      Effect.succeed(Struct.evolve(current, { defaultReplyMode: () => mode })),
    ).pipe(Effect.map(discordReply)),

  'discord.setDefaultAccess': ({ effect }, state) =>
    transition(state, current =>
      Effect.succeed(Struct.evolve(current, { defaultAccess: () => effect })),
    ).pipe(Effect.map(discordReply)),

  'discord.setAccessRule': (payload, state) =>
    transition(state, current => setAccessRule(current, payload)).pipe(Effect.map(discordReply)),

  'discord.removeAccessRule': (payload, state) =>
    transition(state, current => removeAccessRule(current, payload)).pipe(Effect.map(discordReply)),

  'mcp.list': (_payload, state) => Ref.get(state).pipe(Effect.map(current => current.mcpServers)),

  'mcp.add': (payload, state) =>
    transition(state, current => addMcpServer(current, payload)).pipe(
      Effect.map(current => current.mcpServers),
    ),

  'mcp.remove': ({ id }, state) =>
    transition(state, current =>
      current.mcpServers.some(server => server.id === id)
        ? Effect.succeed(
            Struct.evolve(current, {
              mcpServers: servers => Array.filter(servers, server => server.id !== id),
            }),
          )
        : Effect.fail(`Unknown MCP server ${id}`),
    ).pipe(Effect.map(current => current.mcpServers)),

  'mcp.setEnabled': ({ id, enabled }, state) =>
    transition(state, current =>
      current.mcpServers.some(server => server.id === id)
        ? Effect.succeed(
            Struct.evolve(current, {
              mcpServers: servers =>
                servers.map(server =>
                  server.id === id
                    ? Struct.evolve(server, {
                        enabled: () => enabled,
                        status: () => (enabled ? 'idle' : 'disconnected'),
                      })
                    : server,
                ),
            }),
          )
        : Effect.fail(`Unknown MCP server ${id}`),
    ).pipe(Effect.map(current => current.mcpServers)),

  'mcp.login': ({ id }, state) =>
    Ref.get(state).pipe(
      Effect.flatMap(current =>
        current.mcpServers.some(server => server.id === id && server.transport === 'http')
          ? Effect.succeed({ url: `/settings/mcp?logged-in=${id}` })
          : Effect.fail(`MCP server '${id}' is not an HTTP server`),
      ),
    ),

  'schedule.get': (_payload, state) => Ref.get(state).pipe(Effect.map(scheduleReply)),

  'schedule.occurrences': ({ start, end, cursor }, state) =>
    Ref.get(state).pipe(
      Effect.map(current => {
        const items = current.schedules
          .filter(item => item.nextDue >= start && item.nextDue <= end)
          .map(item => ({ scheduleId: item.id, at: item.nextDue }))
          .toSorted((a, b) => a.at - b.at || a.scheduleId.localeCompare(b.scheduleId))
          .filter(
            item =>
              cursor === undefined ||
              cursor === null ||
              item.at > cursor.at ||
              (item.at === cursor.at && item.scheduleId > cursor.scheduleId),
          )
        return { occurrences: items, nextCursor: null }
      }),
    ),

  'schedule.setTimezone': ({ timezone }, state) =>
    transition(state, current =>
      timezone.trim() === ''
        ? Effect.fail('Invalid timezone')
        : Effect.succeed(Struct.evolve(current, { timezone: () => timezone.trim() })),
    ).pipe(Effect.map(scheduleReply)),

  'schedule.add': (payload, state) =>
    transition(state, current =>
      Effect.gen(function* () {
        if (payload.text.trim() === '') return yield* Effect.fail('Task is required')
        if (payload.when.trim() === '') return yield* Effect.fail('Schedule time is required')
        const tz = payload.timezone ?? current.timezone
        const now = Math.floor(Date.now() / 1000)
        const nextDue = payload.kind === 'at' ? parseDateInTimeZone(payload.when, tz) : now + 3600
        if (nextDue === null) return yield* Effect.fail('Invalid schedule time')
        if (payload.kind === 'at' && nextDue <= now) {
          return yield* Effect.fail('at must be in the future')
        }
        const id = `s${current.nextScheduleId}`
        const item: ScheduleItem = {
          id,
          text: payload.text.trim(),
          kind: payload.kind,
          when: payload.when.trim(),
          timezone: tz,
          nextDue,
          target: null,
        }
        return Struct.evolve(current, {
          schedules: list => [...list, item],
          nextScheduleId: n => n + 1,
        })
      }),
    ).pipe(Effect.map(scheduleReply)),

  'schedule.remove': ({ id }, state) =>
    transition(state, current =>
      Effect.succeed(
        Struct.evolve(current, {
          schedules: list => list.filter(item => item.id !== id),
        }),
      ),
    ).pipe(Effect.map(scheduleReply)),

  'checkin.set': (payload, state) =>
    transition(state, current =>
      Effect.gen(function* () {
        if (payload.every < 300) return yield* Effect.fail('Interval must be at least 5 minutes')
        if (payload.days.length === 0) return yield* Effect.fail('Choose at least one day')
        if (payload.startHour >= payload.endHour || payload.endHour > 24) {
          return yield* Effect.fail('End hour must be after start hour')
        }
        return Struct.evolve(current, { checkin: () => payload })
      }),
    ).pipe(Effect.map(scheduleReply)),

  'checkin.clear': (_payload, state) =>
    transition(state, current =>
      Effect.succeed(Struct.evolve(current, { checkin: () => null })),
    ).pipe(Effect.map(scheduleReply)),

  'watch.add': (payload, state) =>
    transition(state, current =>
      Effect.gen(function* () {
        if (payload.text.trim() === '') return yield* Effect.fail('Watch text is required')
        const now = Math.floor(Date.now() / 1000)
        let until: number | null = null
        if (payload.until !== null && payload.until.trim() !== '') {
          until = parseDateInTimeZone(payload.until, current.timezone)
          if (until === null) return yield* Effect.fail('Invalid watch expiration')
          if (until <= now) return yield* Effect.fail('until must be in the future')
        }
        const id = `w${current.nextWatchId}`
        const item: WatchItem = { id, text: payload.text.trim(), until, target: null }
        return Struct.evolve(current, {
          watches: list => [...list, item],
          nextWatchId: n => n + 1,
        })
      }),
    ).pipe(Effect.map(scheduleReply)),

  'watch.remove': ({ id }, state) =>
    transition(state, current =>
      Effect.succeed(
        Struct.evolve(current, {
          watches: list => list.filter(item => item.id !== id),
        }),
      ),
    ).pipe(Effect.map(scheduleReply)),

  'usage.get': ({ days }) => Effect.succeed(usageReply(days)),

  'webhooks.list': (_payload, state) => Ref.get(state).pipe(Effect.map(webhooksReply)),

  'webhooks.create': ({ name }, state) =>
    transition(state, current => {
      const trimmed = name.trim()
      if (trimmed === '') {
        return Effect.fail('Webhook name is required')
      }
      const webhook: Webhook = {
        id: `wh${current.nextWebhookId}`,
        name: trimmed,
        token: makeWebhookToken(current.nextWebhookId),
        enabled: true,
        createdAt: Math.floor(Date.now() / 1000),
        lastTriggeredAt: null,
      }
      return Effect.succeed(
        Struct.evolve(current, {
          webhooks: list => [...list, webhook],
          nextWebhookId: n => n + 1,
        }),
      )
    }).pipe(Effect.map(webhooksReply)),

  'webhooks.setEnabled': ({ id, enabled }, state) =>
    transition(state, current =>
      current.webhooks.some(webhook => webhook.id === id)
        ? Effect.succeed(
            Struct.evolve(current, {
              webhooks: list =>
                list.map(webhook =>
                  webhook.id === id ? Struct.evolve(webhook, { enabled: () => enabled }) : webhook,
                ),
            }),
          )
        : Effect.fail(`Unknown webhook ${id}`),
    ).pipe(Effect.map(webhooksReply)),

  'webhooks.remove': ({ id }, state) =>
    transition(state, current =>
      current.webhooks.some(webhook => webhook.id === id)
        ? Effect.succeed(
            Struct.evolve(current, {
              webhooks: list => list.filter(webhook => webhook.id !== id),
            }),
          )
        : Effect.fail(`Unknown webhook ${id}`),
    ).pipe(Effect.map(webhooksReply)),

  'secrets.list': (_payload, state) => Ref.get(state).pipe(Effect.map(secretsReply)),

  'secrets.set': ({ name, value }, state) =>
    transition(state, current => {
      if (!VALID_SECRET_NAME.test(name)) {
        return Effect.fail(
          'Name must use 1–64 letters, numbers, dots, underscores or hyphens, not starting with a dot',
        )
      }
      if (value.trim() === '') {
        return Effect.fail('Secret value is required')
      }
      const now = Math.floor(Date.now() / 1000)
      const previous = current.secrets.find(secret => secret.name === name)
      // The mock keeps metadata only, like the list reply; the value is never read.
      const secret: Secret = { name, createdAt: previous?.createdAt ?? now, updatedAt: now }
      return Effect.succeed(
        Struct.evolve(current, {
          secrets: list =>
            previous === undefined
              ? [...list, secret]
              : list.map(entry => (entry.name === name ? secret : entry)),
        }),
      )
    }).pipe(Effect.map(secretsReply)),

  'secrets.remove': ({ name }, state) =>
    transition(state, current =>
      current.secrets.some(secret => secret.name === name)
        ? Effect.succeed(
            Struct.evolve(current, {
              secrets: list => list.filter(secret => secret.name !== name),
            }),
          )
        : Effect.fail(`Unknown secret ${name}`),
    ).pipe(Effect.map(secretsReply)),

  'secrets.request': ({ name }, state) =>
    Effect.gen(function* () {
      const current = yield* Ref.get(state)
      if (!VALID_SECRET_NAME.test(name)) {
        return yield* Effect.fail(
          'Name must use 1–64 letters, numbers, dots, underscores or hyphens, not starting with a dot',
        )
      }
      if (current.publicUrl === null) {
        return yield* Effect.fail('Request links require a public URL')
      }
      const now = Math.floor(Date.now() / 1000)
      const reply: SecretRequestLink = {
        url: `https://example.test/secret/${crypto.randomUUID()}`,
        expiresAt: now + 600,
      }
      return reply
    }),
}

const replyOk = (id: string, payload: ReplyPayload<RequestType>): ReplyFrame => ({
  id,
  ok: true,
  payload,
})

const replyError = (id: string, error: string): ReplyFrame => ({
  id,
  ok: false,
  error,
})

const toggleDisabledServer = (
  list: ReadonlyArray<string>,
  id: string,
  enabled: boolean,
): ReadonlyArray<string> =>
  enabled ? list.filter(entry => entry !== id) : list.includes(id) ? list : [...list, id]

const withoutSkillMode = (modes: Readonly<Record<string, BotSkillMode>>, name: string) => {
  const next = { ...modes }
  delete next[name]
  return next
}

const botControlHandlers = {
  'bots.list': (_payload: RequestPayload<'bots.list'>, rootRef: Ref.Ref<MockRoot>) =>
    Ref.get(rootRef).pipe(Effect.map(botsReply)),

  'bots.create': (
    { id: rawId, name: rawName }: RequestPayload<'bots.create'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const id = rawId.trim()
      const name = rawName.trim()
      if (!VALID_BOT_ID.test(id)) {
        return yield* Effect.fail(
          "Bot ID must be 1–32 lowercase letters, digits, or '-' (starting with a letter or digit)",
        )
      }
      if (id === DEFAULT_BOT_ID) return yield* Effect.fail("Bot ID 'default' is reserved")
      if (name === '' || name.length > 64) {
        return yield* Effect.fail('Bot name must be 1–64 characters')
      }
      if (root.bots.some(bot => bot.id === id)) {
        return yield* Effect.fail(`Bot ${id} already exists`)
      }
      const maxCreated = root.bots.reduce((max, bot) => Math.max(max, bot.createdAt), 0)
      const createdAt = Math.max(Date.now(), maxCreated + 1)
      const next: MockRoot = {
        ...root,
        bots: [
          ...root.bots,
          {
            id,
            name,
            enabled: true,
            createdAt,
            generation: root.nextGeneration,
            disabledMcp: [],
            browserProfile: null,
            browserTabs: [],
            managedSkills: [],
            detectedSkills: seedDetectedSkills,
            skillModes: {},
            environment: 'local',
            state: emptyBotState(name, seedState()),
          },
        ],
        nextGeneration: root.nextGeneration + 1,
      }
      yield* Ref.set(rootRef, next)
      return botsReply(next)
    }),

  'bots.update': (
    { id, name, enabled, botGeneration }: RequestPayload<'bots.update'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const existing = root.bots.find(bot => bot.id === id)
      if (existing === undefined) return yield* Effect.fail(`Unknown bot ${id}`)
      yield* checkGeneration(existing, botGeneration)
      const nextName = name !== undefined && name !== null ? name.trim() : existing.name
      if (nextName === '' || nextName.length > 64) {
        return yield* Effect.fail('Bot name must be 1–64 characters')
      }
      const nextEnabled = enabled !== undefined && enabled !== null ? enabled : existing.enabled
      const next: MockRoot = Struct.evolve(root, {
        bots: bots =>
          bots.map(bot =>
            bot.id === id
              ? Struct.evolve(bot, { name: () => nextName, enabled: () => nextEnabled })
              : bot,
          ),
      })
      yield* Ref.set(rootRef, next)
      return botsReply(next)
    }),

  'bots.remove': (
    { id, botGeneration }: RequestPayload<'bots.remove'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      if (id === DEFAULT_BOT_ID) return yield* Effect.fail('Cannot remove the default bot')
      const existing = root.bots.find(bot => bot.id === id)
      if (existing === undefined) return yield* Effect.fail(`Unknown bot ${id}`)
      yield* checkGeneration(existing, botGeneration)
      const next: MockRoot = Struct.evolve(root, {
        bots: bots => bots.filter(bot => bot.id !== id),
      })
      yield* Ref.set(rootRef, next)
      return botsReply(next)
    }),

  'bots.setEnvironment': (
    { botId, environment, botGeneration }: RequestPayload<'bots.setEnvironment'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const bot = root.bots.find(entry => entry.id === botId)
      if (bot === undefined) return yield* Effect.fail(`Unknown bot ${botId}`)
      yield* checkGeneration(bot, botGeneration)
      if (environment !== 'local' && !root.environments.some(entry => entry.name === environment)) {
        return yield* Effect.fail(`Unknown environment ${environment}`)
      }
      const next: MockRoot = Struct.evolve(root, {
        bots: bots =>
          bots.map(entry =>
            entry.id === botId ? Struct.evolve(entry, { environment: () => environment }) : entry,
          ),
      })
      yield* Ref.set(rootRef, next)
      return botsReply(next)
    }),

  'environments.list': (
    _payload: RequestPayload<'environments.list'>,
    rootRef: Ref.Ref<MockRoot>,
  ) => Ref.get(rootRef).pipe(Effect.map(environmentsReply)),

  'environments.accept': (
    { nodeId, name }: RequestPayload<'environments.accept'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const node = root.pendingNodes.find(entry => entry.nodeId === nodeId)
      if (node === undefined) return yield* Effect.fail(`Unknown node ${nodeId}`)
      const trimmed = name?.trim() ?? ''
      const envName = trimmed === '' ? node.hostname.toLowerCase() : trimmed
      if (root.environments.some(entry => entry.name === envName)) {
        return yield* Effect.fail(`Environment ${envName} already exists`)
      }
      const next: MockRoot = Struct.evolve(root, {
        pendingNodes: list => list.filter(entry => entry.nodeId !== nodeId),
        environments: list => [
          ...list,
          {
            name: envName,
            nodeId: node.nodeId,
            hostname: node.hostname,
            version: node.version,
            lastSeen: Math.floor(Date.now() / 1000),
            online: true,
          },
        ],
      })
      yield* Ref.set(rootRef, next)
      return environmentsReply(next)
    }),

  'environments.remove': (
    { name }: RequestPayload<'environments.remove'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const env = root.environments.find(entry => entry.name === name)
      if (env === undefined) return yield* Effect.fail(`Unknown environment ${name}`)
      const next: MockRoot = Struct.evolve(root, {
        environments: list => list.filter(entry => entry.name !== name),
        pendingNodes: list => [
          ...list,
          {
            nodeId: env.nodeId,
            hostname: env.hostname,
            version: env.version ?? 'unknown',
            connectedAt: Math.floor(Date.now() / 1000),
          },
        ],
      })
      yield* Ref.set(rootRef, next)
      return environmentsReply(next)
    }),

  'environments.rename': (
    { name, to }: RequestPayload<'environments.rename'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const env = root.environments.find(entry => entry.name === name)
      if (env === undefined) return yield* Effect.fail(`Unknown environment ${name}`)
      const nextName = to.trim()
      if (nextName === '') return yield* Effect.fail('Environment name is required')
      if (root.environments.some(entry => entry.name === nextName && entry.name !== name)) {
        return yield* Effect.fail(`Environment ${nextName} already exists`)
      }
      const next: MockRoot = Struct.evolve(root, {
        environments: list =>
          list.map(entry => (entry.name === name ? { ...entry, name: nextName } : entry)),
        bots: bots =>
          bots.map(bot =>
            bot.environment === name ? Struct.evolve(bot, { environment: () => nextName }) : bot,
          ),
      })
      yield* Ref.set(rootRef, next)
      return environmentsReply(next)
    }),

  'backup.get': (_payload: RequestPayload<'backup.get'>, rootRef: Ref.Ref<MockRoot>) =>
    Ref.get(rootRef).pipe(Effect.map(root => backupStateReply(root.backup))),

  'backup.save': (payload: RequestPayload<'backup.save'>, rootRef: Ref.Ref<MockRoot>) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const backup = yield* saveBackupConfig(root.backup, payload)
      const next: MockRoot = { ...root, backup }
      yield* Ref.set(rootRef, next)
      return backupStateReply(backup)
    }),

  'backup.clear': (_payload: RequestPayload<'backup.clear'>, rootRef: Ref.Ref<MockRoot>) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const backup = emptyBackup()
      const next: MockRoot = { ...root, backup }
      yield* Ref.set(rootRef, next)
      return backupStateReply(backup)
    }),

  'backup.test': (_payload: RequestPayload<'backup.test'>, rootRef: Ref.Ref<MockRoot>) =>
    Ref.get(rootRef).pipe(
      Effect.flatMap(root =>
        root.backup.config === null
          ? Effect.fail('Save a backup configuration first')
          : Effect.succeed({ ok: true as const }),
      ),
    ),

  'backup.run': (_payload: RequestPayload<'backup.run'>, rootRef: Ref.Ref<MockRoot>) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const backup = yield* runMockBackup(root.backup)
      const next: MockRoot = { ...root, backup }
      yield* Ref.set(rootRef, next)
      return backupStateReply(backup)
    }),

  'backup.list': (_payload: RequestPayload<'backup.list'>, rootRef: Ref.Ref<MockRoot>) =>
    Ref.get(rootRef).pipe(Effect.map(root => ({ backups: root.backup.backups }))),

  'browser.status': (_payload: RequestPayload<'browser.status'>, rootRef: Ref.Ref<MockRoot>) =>
    Ref.get(rootRef).pipe(Effect.map(browserStatusReply)),

  'browser.profiles.add': (
    { name: rawName }: RequestPayload<'browser.profiles.add'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const name = rawName.trim()
      if (!VALID_BROWSER_PROFILE.test(name)) {
        return yield* Effect.fail("Profile names use lowercase letters, digits and '-' (max 64)")
      }
      if (root.browserProfiles.includes(name)) {
        return yield* Effect.fail(`Browser profile '${name}' already exists`)
      }
      const next: MockRoot = Struct.evolve(root, {
        browserProfiles: profiles => [...profiles, name].toSorted((a, b) => a.localeCompare(b)),
      })
      yield* Ref.set(rootRef, next)
      return browserStatusReply(next)
    }),

  'browser.profiles.remove': (
    { name }: RequestPayload<'browser.profiles.remove'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      if (!root.browserProfiles.includes(name)) {
        return yield* Effect.fail(`Unknown browser profile '${name}'`)
      }
      const next: MockRoot = Struct.evolve(root, {
        browserProfiles: profiles => profiles.filter(profile => profile !== name),
        bots: bots =>
          bots.map(bot =>
            bot.browserProfile === name ? Struct.evolve(bot, { browserProfile: () => null }) : bot,
          ),
      })
      yield* Ref.set(rootRef, next)
      return browserStatusReply(next)
    }),

  'bot.browser.get': (
    { botId, botGeneration }: RequestPayload<'bot.browser.get'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const resolved = botId ?? DEFAULT_BOT_ID
      const bot = root.bots.find(entry => entry.id === resolved)
      if (bot !== undefined) yield* checkGeneration(bot, botGeneration)
      return yield* botBrowserReply(root, resolved)
    }),

  'bot.browser.set': (
    { botId: rawBotId, botGeneration, profile }: RequestPayload<'bot.browser.set'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const botId = rawBotId ?? DEFAULT_BOT_ID
      const target = root.bots.find(bot => bot.id === botId)
      if (target === undefined) {
        return yield* Effect.fail(`Unknown bot ${botId}`)
      }
      yield* checkGeneration(target, botGeneration)
      if (profile !== null && !root.browserProfiles.includes(profile)) {
        return yield* Effect.fail(`Unknown browser profile '${profile}'`)
      }
      const next: MockRoot = Struct.evolve(root, {
        bots: bots =>
          bots.map(bot =>
            bot.id === botId ? Struct.evolve(bot, { browserProfile: () => profile }) : bot,
          ),
      })
      yield* Ref.set(rootRef, next)
      return yield* botBrowserReply(next, botId)
    }),

  'browser.tabs': (
    { botId, botGeneration }: RequestPayload<'browser.tabs'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const bot = yield* browserBot(root, botId, botGeneration)
      return browserTabsReply(bot)
    }),

  'browser.thumbnail': (
    { botId, botGeneration, tab: tabId }: RequestPayload<'browser.thumbnail'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const bot = yield* browserBot(root, botId, botGeneration)
      const tab = bot.browserTabs.find(entry => entry.tab === tabId)
      if (tab === undefined) return yield* Effect.fail(`Unknown browser tab ${tabId}`)
      return { jpeg: mockThumbnail(tab) }
    }),

  'browser.open': (
    { botId, botGeneration, url: rawUrl }: RequestPayload<'browser.open'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const bot = yield* browserBot(root, botId, botGeneration)
      if (bot.browserProfile === null) {
        return yield* Effect.fail('Choose a browser profile first')
      }
      const url = rawUrl?.trim() || 'https://example.com/'
      let title = url
      try {
        title = new URL(url).hostname
      } catch {
        return yield* Effect.fail('Enter a valid URL')
      }
      const tab: MockBrowserTab = {
        tab: `tab-${crypto.randomUUID().slice(0, 8)}`,
        profile: bot.browserProfile,
        url,
        title,
        kept: true,
        task: null,
        control: 'unclaimed',
        generation: 0,
        viewportWidth: 1280,
        viewportHeight: 800,
      }
      yield* Ref.set(
        rootRef,
        updateBrowserTabs(root, bot.id, tabs => [...tabs, tab]),
      )
      return publicBrowserTab(tab)
    }),

  'browser.keep': (
    { botId, botGeneration, tab: tabId }: RequestPayload<'browser.keep'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const bot = yield* browserBot(root, botId, botGeneration)
      const tab = bot.browserTabs.find(entry => entry.tab === tabId)
      if (tab === undefined) return yield* Effect.fail(`Unknown browser tab ${tabId}`)
      const nextTab: MockBrowserTab = { ...tab, kept: true, task: null }
      yield* Ref.set(
        rootRef,
        updateBrowserTabs(root, bot.id, tabs =>
          tabs.map(entry => (entry.tab === tabId ? nextTab : entry)),
        ),
      )
      return publicBrowserTab(nextTab)
    }),

  'browser.close': (
    { botId, botGeneration, tab: tabId }: RequestPayload<'browser.close'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const bot = yield* browserBot(root, botId, botGeneration)
      if (!bot.browserTabs.some(entry => entry.tab === tabId)) {
        return yield* Effect.fail(`Unknown browser tab ${tabId}`)
      }
      const next = updateBrowserTabs(root, bot.id, tabs =>
        tabs.filter(entry => entry.tab !== tabId),
      )
      yield* Ref.set(rootRef, next)
      const nextBot = next.bots.find(entry => entry.id === bot.id)
      return { tabs: nextBot === undefined ? [] : browserTabsReply(nextBot).tabs }
    }),

  'browser.watch': (
    { botId, botGeneration, tab: tabId }: RequestPayload<'browser.watch'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const bot = yield* browserBot(root, botId, botGeneration)
      if (!bot.browserTabs.some(entry => entry.tab === tabId)) {
        return yield* Effect.fail(`Unknown browser tab ${tabId}`)
      }
      watchedBrowserTabs.add(tabId)
      return {}
    }),

  'browser.unwatch': (
    { botId, botGeneration, tab: tabId }: RequestPayload<'browser.unwatch'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const bot = yield* browserBot(root, botId, botGeneration)
      if (!bot.browserTabs.some(entry => entry.tab === tabId)) {
        return yield* Effect.fail(`Unknown browser tab ${tabId}`)
      }
      watchedBrowserTabs.delete(tabId)
      yield* Ref.set(
        rootRef,
        updateBrowserTabs(root, bot.id, tabs =>
          tabs.map(entry =>
            entry.tab === tabId && entry.control === 'you'
              ? { ...entry, control: 'unclaimed' as const, generation: entry.generation + 1 }
              : entry,
          ),
        ),
      )
      return {}
    }),

  'browser.ack': (_payload: RequestPayload<'browser.ack'>, _rootRef: Ref.Ref<MockRoot>) =>
    Effect.succeed({}),

  'browser.control.take': (
    { botId, botGeneration, tab: tabId }: RequestPayload<'browser.control.take'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const bot = yield* browserBot(root, botId, botGeneration)
      const tab = bot.browserTabs.find(entry => entry.tab === tabId)
      if (tab === undefined) return yield* Effect.fail(`Unknown browser tab ${tabId}`)
      const nextTab: MockBrowserTab = { ...tab, control: 'you', generation: tab.generation + 1 }
      yield* Ref.set(
        rootRef,
        updateBrowserTabs(root, bot.id, tabs =>
          tabs.map(entry => (entry.tab === tabId ? nextTab : entry)),
        ),
      )
      return publicBrowserTab(nextTab)
    }),

  'browser.control.release': (
    { botId, botGeneration, tab: tabId }: RequestPayload<'browser.control.release'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const bot = yield* browserBot(root, botId, botGeneration)
      const tab = bot.browserTabs.find(entry => entry.tab === tabId)
      if (tab === undefined) return yield* Effect.fail(`Unknown browser tab ${tabId}`)
      const nextTab: MockBrowserTab = {
        ...tab,
        control: 'unclaimed',
        generation: tab.generation + 1,
      }
      yield* Ref.set(
        rootRef,
        updateBrowserTabs(root, bot.id, tabs =>
          tabs.map(entry => (entry.tab === tabId ? nextTab : entry)),
        ),
      )
      return publicBrowserTab(nextTab)
    }),

  'browser.input': (
    { botId, botGeneration, tab: tabId }: RequestPayload<'browser.input'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const bot = yield* browserBot(root, botId, botGeneration)
      const tab = bot.browserTabs.find(entry => entry.tab === tabId)
      if (tab === undefined) return yield* Effect.fail(`Unknown browser tab ${tabId}`)
      if (tab.control !== 'you') return yield* Effect.fail('You do not control this tab')
      return {}
    }),

  'browser.navigate': (
    { botId, botGeneration, tab: tabId, url }: RequestPayload<'browser.navigate'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const bot = yield* browserBot(root, botId, botGeneration)
      const tab = bot.browserTabs.find(entry => entry.tab === tabId)
      if (tab === undefined) return yield* Effect.fail(`Unknown browser tab ${tabId}`)
      if (tab.control !== 'you') return yield* Effect.fail('You do not control this tab')
      const target = url.includes('://') ? url : `https://${url}`
      yield* Ref.set(
        rootRef,
        updateBrowserTabs(root, bot.id, tabs =>
          tabs.map(entry =>
            entry.tab === tabId ? { ...entry, url: target, title: target } : entry,
          ),
        ),
      )
      return {}
    }),

  'browser.back': (
    { botId, botGeneration, tab: tabId }: RequestPayload<'browser.back'>,
    rootRef: Ref.Ref<MockRoot>,
  ) => mockControlledTab(rootRef, botId, botGeneration, tabId).pipe(Effect.as({})),

  'browser.forward': (
    { botId, botGeneration, tab: tabId }: RequestPayload<'browser.forward'>,
    rootRef: Ref.Ref<MockRoot>,
  ) => mockControlledTab(rootRef, botId, botGeneration, tabId).pipe(Effect.as({})),

  'browser.reload': (
    { botId, botGeneration, tab: tabId }: RequestPayload<'browser.reload'>,
    rootRef: Ref.Ref<MockRoot>,
  ) => mockControlledTab(rootRef, botId, botGeneration, tabId).pipe(Effect.as({})),

  'browser.copy': (
    { botId, botGeneration, tab: tabId }: RequestPayload<'browser.copy'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    mockControlledTab(rootRef, botId, botGeneration, tabId).pipe(
      Effect.as({ text: 'mock selection' }),
    ),

  'browser.resize': (
    { botId, botGeneration, tab: tabId, width, height }: RequestPayload<'browser.resize'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const bot = yield* browserBot(root, botId, botGeneration)
      const tab = bot.browserTabs.find(entry => entry.tab === tabId)
      if (tab === undefined) return yield* Effect.fail(`Unknown browser tab ${tabId}`)
      if (tab.control !== 'you') return yield* Effect.fail('You do not control this tab')
      yield* Ref.set(
        rootRef,
        updateBrowserTabs(root, bot.id, tabs =>
          tabs.map(entry =>
            entry.tab === tabId
              ? { ...entry, viewportWidth: Math.max(1, width), viewportHeight: Math.max(1, height) }
              : entry,
          ),
        ),
      )
      return {}
    }),

  'bot.mcp.get': (
    { botId, botGeneration }: RequestPayload<'bot.mcp.get'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const resolved = botId ?? DEFAULT_BOT_ID
      const bot = root.bots.find(entry => entry.id === resolved)
      if (bot !== undefined) yield* checkGeneration(bot, botGeneration)
      return yield* botMcpReply(root, resolved)
    }),

  'bot.skills.list': (
    { botId, botGeneration }: RequestPayload<'bot.skills.list'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const resolved = botId ?? DEFAULT_BOT_ID
      const bot = root.bots.find(entry => entry.id === resolved)
      if (bot !== undefined) yield* checkGeneration(bot, botGeneration)
      return yield* botSkillsReply(root, resolved)
    }),

  'bot.skills.setMode': (
    { botId: rawBotId, botGeneration, name, mode }: RequestPayload<'bot.skills.setMode'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const botId = rawBotId ?? DEFAULT_BOT_ID
      const target = root.bots.find(bot => bot.id === botId)
      if (target === undefined) {
        return yield* Effect.fail(`Unknown bot ${botId}`)
      }
      yield* checkGeneration(target, botGeneration)
      if (!environmentOnline(root, target.environment)) {
        return yield* Effect.fail(`Environment '${target.environment}' is offline`)
      }
      const exists =
        target.managedSkills.some(skill => skill.name === name) ||
        target.detectedSkills.some(skill => skill.name === name)
      if (!exists) {
        return yield* Effect.fail(`no skill named ${name}`)
      }
      const next: MockRoot = Struct.evolve(root, {
        bots: bots =>
          bots.map(bot =>
            bot.id === botId
              ? Struct.evolve(bot, { skillModes: modes => ({ ...modes, [name]: mode }) })
              : bot,
          ),
      })
      yield* Ref.set(rootRef, next)
      return yield* botSkillsReply(next, botId)
    }),

  'bot.skills.remove': (
    { botId: rawBotId, botGeneration, name }: RequestPayload<'bot.skills.remove'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const botId = rawBotId ?? DEFAULT_BOT_ID
      const target = root.bots.find(bot => bot.id === botId)
      if (target === undefined) {
        return yield* Effect.fail(`Unknown bot ${botId}`)
      }
      yield* checkGeneration(target, botGeneration)
      if (!environmentOnline(root, target.environment)) {
        return yield* Effect.fail(`Environment '${target.environment}' is offline`)
      }
      const managed = target.managedSkills.some(skill => skill.name === name)
      const detected = target.detectedSkills.some(skill => skill.name === name)
      if (!managed && !detected) {
        return yield* Effect.fail(`no skill named ${name}`)
      }
      const next: MockRoot = managed
        ? Struct.evolve(root, {
            bots: bots =>
              bots.map(bot =>
                bot.id === botId
                  ? Struct.evolve(bot, {
                      managedSkills: skills => skills.filter(skill => skill.name !== name),
                      skillModes: modes => withoutSkillMode(modes, name),
                    })
                  : bot,
              ),
          })
        : Struct.evolve(root, {
            bots: bots =>
              bots.map(bot =>
                bot.id === botId
                  ? Struct.evolve(bot, {
                      detectedSkills: skills => skills.filter(skill => skill.name !== name),
                      skillModes: modes => withoutSkillMode(modes, name),
                    })
                  : bot,
              ),
          })
      yield* Ref.set(rootRef, next)
      return yield* botSkillsReply(next, botId)
    }),

  'bot.skills.githubPreview': (
    { botId: rawBotId, botGeneration, url, path }: RequestPayload<'bot.skills.githubPreview'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const botId = rawBotId ?? DEFAULT_BOT_ID
      const target = root.bots.find(bot => bot.id === botId)
      if (target === undefined) {
        return yield* Effect.fail(`Unknown bot ${botId}`)
      }
      yield* checkGeneration(target, botGeneration)
      if (!environmentOnline(root, target.environment)) {
        return yield* Effect.fail(`Environment '${target.environment}' is offline`)
      }
      return yield* githubPreviewReply({ url, path })
    }),

  'bot.skills.githubImport': (
    { botId: rawBotId, botGeneration, folders }: RequestPayload<'bot.skills.githubImport'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const botId = rawBotId ?? DEFAULT_BOT_ID
      const target = root.bots.find(bot => bot.id === botId)
      if (target === undefined) {
        return yield* Effect.fail(`Unknown bot ${botId}`)
      }
      yield* checkGeneration(target, botGeneration)
      if (!environmentOnline(root, target.environment)) {
        return yield* Effect.fail(`Environment '${target.environment}' is offline`)
      }
      const next: MockRoot = Struct.evolve(root, {
        bots: bots =>
          bots.map(bot =>
            bot.id === botId
              ? Struct.evolve(bot, {
                  managedSkills: skills => mergeImportedSkills(skills, folders),
                })
              : bot,
          ),
      })
      yield* Ref.set(rootRef, next)
      return yield* botSkillsReply(next, botId)
    }),

  'bot.skills.importFromBot': (
    {
      botId: rawBotId,
      botGeneration,
      fromBotId,
      fromBotGeneration,
      names,
    }: RequestPayload<'bot.skills.importFromBot'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const botId = rawBotId ?? DEFAULT_BOT_ID
      const target = root.bots.find(bot => bot.id === botId)
      if (target === undefined) {
        return yield* Effect.fail(`Unknown bot ${botId}`)
      }
      yield* checkGeneration(target, botGeneration)
      if (!environmentOnline(root, target.environment)) {
        return yield* Effect.fail(`Environment '${target.environment}' is offline`)
      }
      if (fromBotId === botId) {
        return yield* Effect.fail('choose another bot to import from')
      }
      if (names.length === 0) {
        return yield* Effect.fail('choose at least one skill')
      }
      const sourceBot = root.bots.find(bot => bot.id === fromBotId)
      if (sourceBot === undefined) {
        return yield* Effect.fail(`Unknown bot ${fromBotId}`)
      }
      yield* checkGeneration(sourceBot, fromBotGeneration)
      const source = yield* botSkillsReply(root, fromBotId)
      const incoming: SkillInfo[] = []
      for (const name of names) {
        const skill = source.skills.find(entry => entry.name === name)
        if (skill === undefined) {
          return yield* Effect.fail(`${fromBotId} has no skill named ${name}`)
        }
        if (!incoming.some(entry => entry.name === skill.name)) {
          incoming.push({ name: skill.name, description: skill.description })
        }
      }
      const next: MockRoot = Struct.evolve(root, {
        bots: bots =>
          bots.map(bot =>
            bot.id === botId
              ? Struct.evolve(bot, {
                  managedSkills: skills => mergeSkillInfos(skills, incoming),
                })
              : bot,
          ),
      })
      yield* Ref.set(rootRef, next)
      return yield* botSkillsReply(next, botId)
    }),

  'bot.skills.read': (
    { botId: rawBotId, botGeneration, name }: RequestPayload<'bot.skills.read'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const botId = rawBotId ?? DEFAULT_BOT_ID
      const target = root.bots.find(bot => bot.id === botId)
      if (target === undefined) {
        return yield* Effect.fail(`Unknown bot ${botId}`)
      }
      yield* checkGeneration(target, botGeneration)
      const { skills } = yield* botSkillsReply(root, botId)
      const skill = skills.find(entry => entry.name === name)
      if (skill === undefined) {
        return yield* Effect.fail(`no skill named ${name}`)
      }
      return {
        name: skill.name,
        description: skill.description,
        source: skill.source,
        content: `# ${skill.name}\n\n${skill.description}\n\n## Steps\n\n1. Read the request.\n2. Follow this skill.`,
        files: skill.source === 'managed' ? ['references/guide.md'] : [],
      }
    }),

  'bot.skills.adopt': (
    { botId: rawBotId, botGeneration, name }: RequestPayload<'bot.skills.adopt'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const botId = rawBotId ?? DEFAULT_BOT_ID
      const target = root.bots.find(bot => bot.id === botId)
      if (target === undefined) {
        return yield* Effect.fail(`Unknown bot ${botId}`)
      }
      yield* checkGeneration(target, botGeneration)
      if (!environmentOnline(root, target.environment)) {
        return yield* Effect.fail(`Environment '${target.environment}' is offline`)
      }
      const detected = target.detectedSkills.find(skill => skill.name === name)
      if (detected === undefined) {
        return yield* Effect.fail(`no detected skill named ${name}`)
      }
      const next: MockRoot = Struct.evolve(root, {
        bots: bots =>
          bots.map(bot =>
            bot.id === botId
              ? Struct.evolve(bot, {
                  managedSkills: skills =>
                    skills.some(skill => skill.name === name) ? skills : [...skills, detected],
                  detectedSkills: skills => skills.filter(skill => skill.name !== name),
                })
              : bot,
          ),
      })
      yield* Ref.set(rootRef, next)
      return yield* botSkillsReply(next, botId)
    }),

  'bot.mcp.setEnabled': (
    { botId: rawBotId, botGeneration, id, enabled }: RequestPayload<'bot.mcp.setEnabled'>,
    rootRef: Ref.Ref<MockRoot>,
  ) =>
    Effect.gen(function* () {
      const root = yield* Ref.get(rootRef)
      const botId = rawBotId ?? DEFAULT_BOT_ID
      const target = root.bots.find(bot => bot.id === botId)
      if (target === undefined) {
        return yield* Effect.fail(`Unknown bot ${botId}`)
      }
      yield* checkGeneration(target, botGeneration)
      if (!root.mcpServers.some(server => server.id === id)) {
        return yield* Effect.fail(`no MCP server '${id}'`)
      }
      const next: MockRoot = Struct.evolve(root, {
        bots: bots =>
          bots.map(bot =>
            bot.id === botId
              ? Struct.evolve(bot, { disabledMcp: list => toggleDisabledServer(list, id, enabled) })
              : bot,
          ),
      })
      yield* Ref.set(rootRef, next)
      return yield* botMcpReply(next, botId)
    }),
} satisfies {
  readonly [
    K in
      | 'bots.list'
      | 'bots.create'
      | 'bots.update'
      | 'bots.remove'
      | 'bots.setEnvironment'
      | 'bot.mcp.get'
      | 'bot.mcp.setEnabled'
      | 'browser.status'
      | 'browser.profiles.add'
      | 'browser.profiles.remove'
      | 'bot.browser.get'
      | 'bot.browser.set'
      | 'browser.tabs'
      | 'browser.thumbnail'
      | 'browser.open'
      | 'browser.keep'
      | 'browser.close'
      | 'browser.watch'
      | 'browser.unwatch'
      | 'browser.ack'
      | 'browser.control.take'
      | 'browser.control.release'
      | 'browser.input'
      | 'browser.resize'
      | 'browser.navigate'
      | 'browser.back'
      | 'browser.forward'
      | 'browser.reload'
      | 'browser.copy'
      | 'bot.skills.list'
      | 'bot.skills.setMode'
      | 'bot.skills.remove'
      | 'bot.skills.githubPreview'
      | 'bot.skills.githubImport'
      | 'bot.skills.importFromBot'
      | 'bot.skills.adopt'
      | 'bot.skills.read'
      | 'environments.list'
      | 'environments.accept'
      | 'environments.remove'
      | 'environments.rename'
      | 'backup.get'
      | 'backup.save'
      | 'backup.clear'
      | 'backup.test'
      | 'backup.run'
      | 'backup.list'
  ]: (
    payload: RequestPayload<K>,
    rootRef: Ref.Ref<MockRoot>,
  ) => Effect.Effect<ReplyPayload<K>, string>
}

const botIdOf = (payload: { readonly botId?: string | undefined }): string =>
  payload.botId !== undefined && payload.botId !== '' ? payload.botId : DEFAULT_BOT_ID

const botGenerationOf = (payload: RequestPayload<LegacyRequestType>): number | undefined =>
  'botGeneration' in payload ? payload.botGeneration : undefined

/** Rejects writes aimed at a bot instance that was deleted and recreated with the same slug. */
const checkGeneration = (
  bot: BotRecord,
  botGeneration: number | undefined,
): Effect.Effect<void, string> =>
  botGeneration === undefined || bot.generation === botGeneration
    ? Effect.void
    : Effect.fail(`Bot '${bot.id}' was replaced; reload to continue`)

const runBotScoped = <K extends LegacyRequestType>(
  rootRef: Ref.Ref<MockRoot>,
  type: K,
  decoded: RequestPayload<K>,
): Effect.Effect<ReplyPayload<K>, string> =>
  Effect.gen(function* () {
    const root = yield* Ref.get(rootRef)
    const botId = 'botId' in decoded ? botIdOf(decoded) : DEFAULT_BOT_ID
    const bot = root.bots.find(entry => entry.id === botId)
    if (bot === undefined) return yield* Effect.fail(`Unknown bot ${botId}`)
    yield* checkGeneration(bot, botGenerationOf(decoded))
    const projected: State = {
      ...bot.state,
      botEnabled: bot.enabled,
      providers: root.providers,
      mcpServers: root.mcpServers,
    }
    const tempRef = yield* Ref.make(projected)
    const reply = yield* handlers[type](decoded, tempRef)
    const updated = yield* Ref.get(tempRef)
    const nextRoot: MockRoot = {
      ...root,
      providers: updated.providers,
      mcpServers: updated.mcpServers,
      bots: root.bots.map(entry =>
        entry.id === botId ? Struct.evolve(entry, { state: () => updated }) : entry,
      ),
    }
    yield* Ref.set(rootRef, nextRoot)
    return reply
  })

const removeProviderAcrossBots = (
  payload: RequestPayload<'providers.remove'>,
  rootRef: Ref.Ref<MockRoot>,
): Effect.Effect<ReplyPayload<'providers.remove'>, string> =>
  Effect.gen(function* () {
    const root = yield* Ref.get(rootRef)
    const usedBy = providerInUseByBot(root, payload.id)
    if (usedBy !== null) {
      return yield* Effect.fail(`Provider ${payload.id} is used by a model slot on bot '${usedBy}'`)
    }
    return yield* runBotScoped(rootRef, 'providers.remove', payload)
  })

type RootHandler<K extends RequestType> = (
  payload: RequestPayload<K>,
  rootRef: Ref.Ref<MockRoot>,
) => Effect.Effect<ReplyPayload<K>, string>

const wrapLegacy =
  <K extends LegacyRequestType>(type: K): RootHandler<K> =>
  (payload, rootRef) =>
    runBotScoped(rootRef, type, payload)

const importSecretsFromBot = (
  {
    botId: rawBotId,
    botGeneration,
    fromBotId,
    fromBotGeneration,
    names,
  }: RequestPayload<'secrets.importFromBot'>,
  rootRef: Ref.Ref<MockRoot>,
) =>
  Effect.gen(function* () {
    const root = yield* Ref.get(rootRef)
    const botId = rawBotId ?? DEFAULT_BOT_ID
    const target = root.bots.find(bot => bot.id === botId)
    if (target === undefined) {
      return yield* Effect.fail(`Unknown bot ${botId}`)
    }
    yield* checkGeneration(target, botGeneration)
    if (fromBotId === botId) {
      return yield* Effect.fail('Choose another bot to import from')
    }
    if (names.length === 0) {
      return yield* Effect.fail('Choose at least one secret')
    }
    const source = root.bots.find(bot => bot.id === fromBotId)
    if (source === undefined) {
      return yield* Effect.fail(`Unknown bot ${fromBotId}`)
    }
    yield* checkGeneration(source, fromBotGeneration)

    const requestedNames = [...new Set(names)]
    for (const name of requestedNames) {
      if (!source.state.secrets.some(entry => entry.name === name)) {
        return yield* Effect.fail(`${fromBotId} has no secret named ${name}`)
      }
    }

    const now = Math.floor(Date.now() / 1000)
    const nextTargetState = Struct.evolve(target.state, {
      secrets: secrets => mergeImportedSecrets(secrets, requestedNames, now),
    })
    const next: MockRoot = Struct.evolve(root, {
      bots: bots =>
        bots.map(bot =>
          bot.id === botId ? Struct.evolve(bot, { state: () => nextTargetState }) : bot,
        ),
    })
    yield* Ref.set(rootRef, next)
    return secretsReply(nextTargetState)
  })

// oxlint-disable-next-line anti-slop/no-known-value-widening -- mapped table keeps each handler bound to its request type
const allHandlers: { readonly [K in RequestType]: RootHandler<K> } = {
  ...botControlHandlers,
  'general.get': wrapLegacy('general.get'),
  'general.setAutoRespond': wrapLegacy('general.setAutoRespond'),
  'general.setWebHome': wrapLegacy('general.setWebHome'),
  'chat.history': wrapLegacy('chat.history'),
  'chat.send': wrapLegacy('chat.send'),
  'instructions.get': wrapLegacy('instructions.get'),
  'instructions.set': wrapLegacy('instructions.set'),
  'instructions.reset': wrapLegacy('instructions.reset'),
  'models.get': wrapLegacy('models.get'),
  'models.setMain': wrapLegacy('models.setMain'),
  'models.setCompaction': wrapLegacy('models.setCompaction'),
  'models.setUtility': wrapLegacy('models.setUtility'),
  'models.setDecision': wrapLegacy('models.setDecision'),
  'models.setContextLimit': wrapLegacy('models.setContextLimit'),
  'models.setImages': wrapLegacy('models.setImages'),
  'models.setEnabled': wrapLegacy('models.setEnabled'),
  'providers.list': wrapLegacy('providers.list'),
  'providers.add': wrapLegacy('providers.add'),
  'providers.setKey': wrapLegacy('providers.setKey'),
  'providers.remove': removeProviderAcrossBots,
  'providers.refresh': wrapLegacy('providers.refresh'),
  'discord.get': wrapLegacy('discord.get'),
  'discord.directory': wrapLegacy('discord.directory'),
  'discord.allow': wrapLegacy('discord.allow'),
  'discord.disallow': wrapLegacy('discord.disallow'),
  'discord.setHome': wrapLegacy('discord.setHome'),
  'discord.setToken': wrapLegacy('discord.setToken'),
  'discord.clearToken': wrapLegacy('discord.clearToken'),
  'discord.setInteractionMode': wrapLegacy('discord.setInteractionMode'),
  'discord.clearInteractionMode': wrapLegacy('discord.clearInteractionMode'),
  'discord.setDefaultInteractionMode': wrapLegacy('discord.setDefaultInteractionMode'),
  'discord.setReplyMode': wrapLegacy('discord.setReplyMode'),
  'discord.clearReplyMode': wrapLegacy('discord.clearReplyMode'),
  'discord.setDefaultReplyMode': wrapLegacy('discord.setDefaultReplyMode'),
  'discord.setDefaultAccess': wrapLegacy('discord.setDefaultAccess'),
  'discord.setAccessRule': wrapLegacy('discord.setAccessRule'),
  'discord.removeAccessRule': wrapLegacy('discord.removeAccessRule'),
  'mcp.list': wrapLegacy('mcp.list'),
  'mcp.add': wrapLegacy('mcp.add'),
  'mcp.remove': wrapLegacy('mcp.remove'),
  'mcp.setEnabled': wrapLegacy('mcp.setEnabled'),
  'mcp.login': wrapLegacy('mcp.login'),
  'schedule.get': wrapLegacy('schedule.get'),
  'schedule.occurrences': wrapLegacy('schedule.occurrences'),
  'schedule.setTimezone': wrapLegacy('schedule.setTimezone'),
  'schedule.add': wrapLegacy('schedule.add'),
  'schedule.remove': wrapLegacy('schedule.remove'),
  'checkin.set': wrapLegacy('checkin.set'),
  'checkin.clear': wrapLegacy('checkin.clear'),
  'watch.add': wrapLegacy('watch.add'),
  'watch.remove': wrapLegacy('watch.remove'),
  'usage.get': wrapLegacy('usage.get'),
  'webhooks.list': wrapLegacy('webhooks.list'),
  'webhooks.create': wrapLegacy('webhooks.create'),
  'webhooks.setEnabled': wrapLegacy('webhooks.setEnabled'),
  'webhooks.remove': wrapLegacy('webhooks.remove'),
  'secrets.list': wrapLegacy('secrets.list'),
  'secrets.set': wrapLegacy('secrets.set'),
  'secrets.remove': wrapLegacy('secrets.remove'),
  'secrets.importFromBot': importSecretsFromBot,
  'secrets.request': wrapLegacy('secrets.request'),
}

const dispatch = <K extends RequestType>(
  rootRef: Ref.Ref<MockRoot>,
  frame: RequestFrame,
  type: K,
): Effect.Effect<ReplyFrame> =>
  // oxlint-disable-next-line effect-local/no-inline-schema-compile -- the payload schema depends on the request type
  Schema.decodeUnknownEffect(requests[type].payload)(frame.payload).pipe(
    Effect.mapError(() => `Invalid ${type} payload`),
    Effect.flatMap(decoded => allHandlers[type](decoded, rootRef)),
    Effect.map(reply => replyOk(frame.id, reply)),
    Effect.catch(error => Effect.succeed(replyError(frame.id, error))),
  )

const serve = (rootRef: Ref.Ref<MockRoot>, frame: RequestFrame): Effect.Effect<ReplyFrame> =>
  isRequestType(frame.type)
    ? dispatch(rootRef, frame, frame.type)
    : Effect.succeed(replyError(frame.id, `Unknown request ${frame.type}`))

const latency = Random.nextIntBetween(150, 351).pipe(
  Effect.flatMap(ms => Effect.sleep(Duration.millis(ms))),
)

const browserMutationTypes: ReadonlySet<string> = new Set([
  'browser.open',
  'browser.keep',
  'browser.close',
  'browser.unwatch',
  'browser.control.take',
  'browser.control.release',
])

const browserMutationPayload = Schema.Struct({ botId: Schema.optional(Schema.String) })

export const mockTransport: Layer.Layer<Transport> = Layer.effect(
  Transport,
  Effect.gen(function* () {
    const rootRef = yield* Ref.make(seedRoot())
    const changes = yield* PubSub.unbounded<DataChange>()

    return Transport.of({
      send: frame =>
        latency.pipe(
          Effect.andThen(serve(rootRef, frame)),
          Effect.tap(reply =>
            reply.ok && browserMutationTypes.has(frame.type)
              ? PubSub.publish(changes, {
                  type: 'changed',
                  botId:
                    Schema.decodeUnknownSync(browserMutationPayload)(frame.payload).botId ??
                    DEFAULT_BOT_ID,
                  topic: 'browser',
                })
              : Effect.void,
          ),
        ),
      subscribeBrowserFrames: (tabId, handler) => {
        let stopped = false
        let sequence = 0
        let timer: ReturnType<typeof setTimeout> | undefined
        const emit = async () => {
          if (stopped) return
          const root = Effect.runSync(Ref.get(rootRef))
          const found = findMockBrowserTab(root, tabId)
          if (found !== null) {
            const canvas = document.createElement('canvas')
            canvas.width = 640
            canvas.height = 400
            paintMockBrowserPage(canvas, found.tab, sequence)
            const jpeg = await canvasJpeg(canvas)
            if (!stopped && jpeg !== null) {
              sequence += 1
              const encoded = encodeBrowserFrame(
                {
                  tab: tabId,
                  frame: sequence,
                  width: found.tab.viewportWidth,
                  height: found.tab.viewportHeight,
                },
                jpeg,
              )
              const frame = parseBrowserFrame(encoded)
              if (frame !== null) handler(frame)
            }
          }
          if (!stopped) timer = setTimeout(() => void emit(), 700)
        }
        timer = setTimeout(() => void emit(), 0)
        return () => {
          stopped = true
          if (timer !== undefined) clearTimeout(timer)
        }
      },
      status: Stream.make(true),
      unauthorized: Stream.empty,
      changes: Stream.fromPubSub(changes),
    })
  }),
)
