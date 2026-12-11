import { Context, Effect, Exit, FileSystem, Layer, Schedule, Scope } from 'effect'
import { HttpClient } from 'effect/http'
import { SqlClient } from 'effect/sql'

import { Calendar } from '../calendar/Calendar.ts'
import { Jobs } from '../jobs/index.ts'
import { jobEventsLayer } from '../loops/PendingEvents.ts'
import {
  AgentInbox,
  ChatLoop,
  ChatModels,
  PendingEvents,
  TaskOrigins,
  TaskSupervisor,
} from '../loops/index.ts'
import { chatSummarizerLayer } from '../loops/ChatSummarizer.ts'
import { MESSENGER_PROMPT } from '../loops/prompt.ts'
import { McpPool } from '../mcp/index.ts'
import { Memory, MemoryStore } from '../memory/index.ts'
import { Messengers, WebChat } from '../messengers/index.ts'
import { decisionClient, llmClient, UsageReporter, type DecisionRequest } from '../models/index.ts'
import { PluginRuntime, Plugins } from '../plugins/index.ts'
import { SecretsStore, SecretTools } from '../secrets/index.ts'
import { Skills } from '../skills/index.ts'
import { Sealer } from '../store/Sealer.ts'
import { storeError } from '../store/errors.ts'
import { TaskSessions, TaskSessionStore } from '../tasks/index.ts'
import { Toolkit } from '../toolkit/Tool.ts'
import { agentToolkitLayer } from './toolkit.ts'
import { usageReporter, usageReporterLayer } from './usage.ts'

interface AgentEntry {
  readonly agentId: string
  readonly workspace: string
  readonly scope: Scope.Closeable
  readonly context: Context.Context<Toolkit | ChatLoop | ChatModels | Skills>
}

export interface AgentRegistry {
  readonly entries: Map<string, AgentEntry>
}

export class AgentRegistryStore extends Context.Service<AgentRegistryStore, AgentRegistry>()(
  '@blob-1/core/serve/agents/AgentRegistryStore',
) {
  static readonly layer = Layer.sync(AgentRegistryStore, () => ({ entries: new Map() }))
}

const joinPath = (base: string, segments: ReadonlyArray<string>) =>
  `${base.replace(/\/+$/, '')}/${segments.join('/')}`

export const workspaceForAgent = (dataDir: string, agentId: string) =>
  agentId === 'default'
    ? joinPath(dataDir, ['workspace'])
    : joinPath(dataDir, ['agents', agentId, 'workspace'])

interface AgentRow {
  readonly id: string
  readonly enabled: number
}

const webAttachLayer = (agentId: string) =>
  Layer.effectDiscard(
    Effect.acquireRelease(
      Effect.flatMap(WebChat, webChat => webChat.attach(agentId)),
      () => Effect.flatMap(WebChat, webChat => webChat.detach(agentId)).pipe(Effect.ignore),
    ),
  )

const agentLayer = (agentId: string, dataDir: string, workspace: string, skillsDir: string) => {
  const core = ChatLoop.layer({ agentId, workspace, messengerPrompt: MESSENGER_PROMPT }).pipe(
    Layer.provideMerge(TaskSupervisor.layer()),
    Layer.provideMerge(TaskSessions.layer({ agentId, workspace })),
    Layer.provideMerge(agentToolkitLayer({ agentId, dataDir })),
    Layer.provideMerge(Memory.layer(agentId)),
    Layer.provideMerge(chatSummarizerLayer),
    Layer.provideMerge(ChatModels.layer(agentId)),
    Layer.provideMerge(TaskOrigins.layer),
    Layer.provideMerge(Jobs.layer({ agentId, workspace })),
    Layer.provideMerge(jobEventsLayer),
    Layer.provideMerge(Skills.layer({ agentId, dataDir, detectedDir: skillsDir })),
    Layer.provideMerge(
      SecretTools.layer({ secretDirectory: context => `${context.workspace}/.secrets` }),
    ),
    Layer.provideMerge(TaskSessionStore.layer),
    Layer.provideMerge(MemoryStore.layer),
    Layer.provideMerge(usageReporterLayer(agentId)),
  )
  return Layer.merge(core, webAttachLayer(agentId))
}

const scopeExit = Exit.void

export const startAgentSupervisor = Effect.fn('ServeAgents.startSupervisor')(function* (
  dataDir: string,
  skillsDir: string,
) {
  const sql = yield* SqlClient.SqlClient
  const taskSessionStore = yield* TaskSessionStore
  const memoryStore = yield* MemoryStore
  const fs = yield* FileSystem.FileSystem
  const registry = yield* AgentRegistryStore
  const inbox = yield* AgentInbox
  const pendingEvents = yield* PendingEvents
  const webChat = yield* WebChat
  const calendar = yield* Calendar
  const messengers = yield* Messengers
  const mcpPool = yield* McpPool
  const plugins = yield* Plugins
  const pluginRuntime = yield* PluginRuntime
  const secretsStore = yield* SecretsStore
  const sealer = yield* Sealer
  const http = yield* HttpClient.HttpClient

  const stopAgent = Effect.fn('ServeAgents.stopAgent')(function* (agentId: string) {
    const entry = registry.entries.get(agentId)
    if (entry === undefined) return
    registry.entries.delete(agentId)
    yield* calendar.removeAgent(agentId)
    yield* Scope.close(entry.scope, scopeExit)
    yield* Effect.logInfo(`agent ${agentId} stopped`)
  })

  const startAgent = Effect.fn('ServeAgents.startAgent')(function* (agentId: string) {
    if (registry.entries.has(agentId)) return
    const workspace = workspaceForAgent(dataDir, agentId)
    const childScope = yield* Scope.make()
    const built = yield* Effect.gen(function* () {
      yield* fs.makeDirectory(workspace, { recursive: true })
      return yield* Layer.buildWithScope(
        agentLayer(agentId, dataDir, workspace, skillsDir),
        childScope,
      )
    }).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.provideService(TaskSessionStore, taskSessionStore),
      Effect.provideService(MemoryStore, memoryStore),
      Effect.provideService(AgentInbox, inbox),
      Effect.provideService(PendingEvents, pendingEvents),
      Effect.provideService(WebChat, webChat),
      Effect.provideService(Calendar, calendar),
      Effect.provideService(Messengers, messengers),
      Effect.provideService(McpPool, mcpPool),
      Effect.provideService(Plugins, plugins),
      Effect.provideService(PluginRuntime, pluginRuntime),
      Effect.provideService(SecretsStore, secretsStore),
      Effect.provideService(Sealer, sealer),
      Effect.provideService(HttpClient.HttpClient, http),
      Effect.result,
    )
    if (built._tag === 'Failure') {
      yield* Scope.close(childScope, scopeExit)
      yield* Effect.logError(
        `agent ${agentId} failed to start: ${built.failure instanceof Error ? built.failure.message : String(built.failure)}`,
      )
      return
    }

    const context = Context.make(Toolkit, Context.get(built.success, Toolkit)).pipe(
      Context.add(ChatLoop, Context.get(built.success, ChatLoop)),
      Context.add(ChatModels, Context.get(built.success, ChatModels)),
      Context.add(Skills, Context.get(built.success, Skills)),
    )
    registry.entries.set(agentId, { agentId, workspace, scope: childScope, context })
    yield* calendar.addAgent(agentId)
    yield* Effect.logInfo(`agent ${agentId} started`)
  })

  const sync = Effect.fn('ServeAgents.syncAgents')(function* () {
    const rows = yield* sql<AgentRow>`
      SELECT id, enabled FROM agents ORDER BY id
    `.pipe(Effect.mapError(storeError('ServeAgents.syncAgents')))
    const wanted = new Set(rows.filter(row => row.enabled === 1).map(row => row.id))
    for (const row of rows) {
      if (row.enabled !== 1) yield* calendar.removeAgent(row.id)
    }
    for (const id of wanted) yield* startAgent(id)
    for (const id of registry.entries.keys()) {
      if (!wanted.has(id)) yield* stopAgent(id)
    }
  })

  const pass = sync().pipe(
    Effect.tapError(error => Effect.logError(`agent supervisor sync failed: ${error.message}`)),
    Effect.ignore,
  )
  yield* pass.pipe(Effect.repeat(Schedule.spaced('2 seconds')), Effect.forkScoped)
  yield* Effect.addFinalizer(() =>
    Effect.forEach([...registry.entries.keys()], id => stopAgent(id), { discard: true }),
  )
})

interface ProviderConfigRow {
  readonly api: 'openai-responses' | 'openai-completions' | 'opencode-go' | 'decision'
  readonly base_url: string
  readonly api_key: string | null
}

interface AgentModelRow {
  readonly decision_provider: string | null
  readonly decision_model: string | null
  readonly utility_provider: string | null
  readonly utility_model: string | null
}

const failMessage = (message: string) => Effect.fail({ message })

const selectedProvider = Effect.fn('ServeAgents.selectedProvider')(function* (providerId: string) {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<ProviderConfigRow>`
    SELECT api, base_url, api_key FROM providers
    WHERE id = ${providerId}
  `.pipe(Effect.mapError(storeError('ServeAgents.provider')))
  return rows[0]
})

const selectedModels = Effect.fn('ServeAgents.selectedModels')(function* (agentId: string) {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<AgentModelRow>`
    SELECT decision_provider, decision_model, utility_provider, utility_model
    FROM agent_models
    WHERE agent_id = ${agentId}
  `.pipe(Effect.mapError(storeError('ServeAgents.models')))
  return rows[0]
})

const configuredModel = Effect.fn('ServeAgents.configuredModel')(function* (
  provider: string,
  model: string,
) {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<{ readonly x: number }>`
    SELECT 1 AS x FROM models
    WHERE provider = ${provider} AND id = ${model}
  `.pipe(Effect.mapError(storeError('ServeAgents.configuredModel')))
  return rows.length !== 0
})

const unsealedKey = Effect.fn('ServeAgents.unsealedKey')(function* (provider: ProviderConfigRow) {
  if (provider.api_key === null) return ''
  const sealer = yield* Sealer
  return yield* sealer.unseal(provider.api_key)
})

export const resolvePluginModel = Effect.fn('ServeAgents.resolvePluginModel')(function* (
  registry: AgentRegistry,
  agentId: string,
  role: 'main' | 'utility',
) {
  if (role === 'main') {
    const entry = registry.entries.get(agentId)
    if (entry === undefined) {
      return yield* failMessage(`agent ${agentId} is not running`)
    }
    const models = Context.get(entry.context, ChatModels)
    const current = yield* models.current.pipe(
      Effect.mapError(error => ({ message: error.message })),
    )
    return current.main.llm
  }

  const sql = yield* SqlClient.SqlClient
  const settings = yield* selectedModels(agentId).pipe(
    Effect.mapError(error => ({ message: error.message })),
  )
  const providerId = settings?.utility_provider
  const modelId = settings?.utility_model
  if (providerId == null || modelId == null) {
    const entry = registry.entries.get(agentId)
    if (entry === undefined) return yield* failMessage(`agent ${agentId} has no utility model`)
    const models = Context.get(entry.context, ChatModels)
    const current = yield* models.current.pipe(
      Effect.mapError(error => ({ message: error.message })),
    )
    return current.main.llm
  }
  const configured = yield* configuredModel(providerId, modelId).pipe(
    Effect.mapError(error => ({ message: error.message })),
  )
  if (!configured) return yield* failMessage(`unknown utility model ${providerId}/${modelId}`)
  const provider = yield* selectedProvider(providerId).pipe(
    Effect.mapError(error => ({ message: error.message })),
  )
  if (provider === undefined) return yield* failMessage(`unknown provider ${providerId}`)
  const apiKey = yield* unsealedKey(provider).pipe(
    Effect.mapError(error => ({ message: error.message })),
  )
  return yield* llmClient({
    api:
      provider.api === 'openai-responses'
        ? 'responses'
        : provider.api === 'opencode-go'
          ? 'opencode-go'
          : 'completions',
    provider: providerId,
    baseUrl: provider.base_url,
    apiKey,
    model: modelId,
    reasoning: 'medium',
    images: false,
    kind: 'utility',
  }).pipe(Effect.provideService(UsageReporter, usageReporter(sql, agentId)))
})

export const decideWithAgentModel = Effect.fn('ServeAgents.decideWithAgentModel')(function* (
  agentId: string,
  request: DecisionRequest,
) {
  const sql = yield* SqlClient.SqlClient
  const settings = yield* selectedModels(agentId).pipe(
    Effect.mapError(error => ({ message: error.message })),
  )
  const providerId = settings?.decision_provider
  const modelId = settings?.decision_model
  if (providerId == null || modelId == null) {
    return yield* failMessage(`agent ${agentId} has no decision model`)
  }
  const provider = yield* selectedProvider(providerId).pipe(
    Effect.mapError(error => ({ message: error.message })),
  )
  if (provider === undefined) return yield* failMessage(`unknown provider ${providerId}`)
  const apiKey = yield* unsealedKey(provider).pipe(
    Effect.mapError(error => ({ message: error.message })),
  )
  const client = yield* decisionClient({
    provider: providerId,
    baseUrl: provider.base_url,
    apiKey,
    model: modelId,
  }).pipe(Effect.provideService(UsageReporter, usageReporter(sql, agentId)))
  return yield* client.decide(request).pipe(Effect.mapError(error => ({ message: error.message })))
})
