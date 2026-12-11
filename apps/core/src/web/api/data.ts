import type {
  AgentModels,
  AgentPlugin,
  AgentSummary,
  ChatPage,
  ModelInfo,
  Provider,
  ProviderApi,
} from '@blob-1/contracts'
import { Effect } from 'effect'
import { SqlClient, SqlError } from 'effect/sql'

import type { WebChatService } from '../../messengers/index.ts'
import type { PluginsService } from '../../plugins/index.ts'
import type { AgentRegistry } from '../../serve/agents.ts'
import { agentBusy } from './activity.ts'

export interface ApiDeps {
  readonly sql: SqlClient.SqlClient
  readonly webChat: WebChatService
  readonly plugins: PluginsService
  readonly registry: AgentRegistry
}

export type DbProviderApi = 'openai-responses' | 'openai-completions' | 'opencode-go' | 'decision'

const providerApiOut = {
  'openai-responses': 'responses',
  'openai-completions': 'completions',
  'opencode-go': 'opencode-go',
  decision: 'decision',
} satisfies Record<DbProviderApi, ProviderApi>

export const providerApiIn = {
  responses: 'openai-responses',
  completions: 'openai-completions',
  'opencode-go': 'opencode-go',
  decision: 'decision',
} satisfies Record<ProviderApi, DbProviderApi>

const sqliteErrorMessage = (error: SqlError.SqlError) => {
  const cause = error.reason.cause
  if (cause instanceof Error) return cause.message
  return cause === undefined ? error.message : String(cause)
}

export const sqlite = <A>(query: Effect.Effect<A, SqlError.SqlError>) =>
  query.pipe(Effect.mapError(sqliteErrorMessage))

interface AgentRow {
  readonly id: string
  readonly name: string
  readonly enabled: number
  readonly created_at: number
  readonly avatar_at: number | null
  readonly default_provider: string | null
  readonly default_model: string | null
}

const agentRows = (sql: SqlClient.SqlClient) =>
  sqlite(sql<AgentRow>`
    SELECT agents.id, agents.name, agents.enabled, agents.created_at,
      agent_avatars.updated_at AS avatar_at,
      agent_models.default_provider, agent_models.default_model
    FROM agents
    LEFT JOIN agent_avatars ON agent_avatars.agent_id = agents.id
    LEFT JOIN agent_models ON agent_models.agent_id = agents.id
    ORDER BY CASE WHEN agents.id = 'default' THEN 0 ELSE 1 END, agents.created_at ASC, agents.id ASC
  `)

export const requireAgent = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  agentId: string,
) {
  const rows = yield* sqlite(
    sql<{ readonly x: number }>`SELECT 1 AS x FROM agents WHERE id = ${agentId}`,
  )
  if (rows.length === 0) return yield* Effect.fail(`Unknown agent ${agentId}`)
})

export const agentsReply = Effect.fn('agentsReply')(function* (deps: ApiDeps) {
  const rows = yield* agentRows(deps.sql)
  return yield* Effect.forEach(rows, row =>
    agentBusy(deps.registry, deps.webChat, row.id).pipe(
      Effect.map(
        busy =>
          ({
            id: row.id,
            name: row.name,
            enabled: row.enabled === 1,
            isDefault: row.id === 'default',
            createdAt: row.created_at,
            avatarAt: row.avatar_at,
            mainModel:
              row.default_provider === null || row.default_model === null
                ? null
                : `${row.default_provider}/${row.default_model}`,
            busy,
          }) satisfies AgentSummary,
      ),
    ),
  )
})

interface ProviderRow {
  readonly id: string
  readonly api: DbProviderApi
  readonly base_url: string
  readonly has_api_key: number
  readonly model_count: number
}

export const providersReply = (sql: SqlClient.SqlClient) =>
  sqlite(sql<ProviderRow>`
    SELECT id, api, base_url, api_key IS NOT NULL AS has_api_key,
      (SELECT COUNT(*) FROM models WHERE models.provider = providers.id) AS model_count
    FROM providers ORDER BY id
  `).pipe(
    Effect.map(rows =>
      rows.map(
        row =>
          ({
            id: row.id,
            api: providerApiOut[row.api],
            baseUrl: row.base_url,
            apiKey: row.has_api_key === 1 ? 'set' : 'missing',
            modelCount: row.model_count,
          }) satisfies Provider,
      ),
    ),
  )

interface CatalogProviderRow {
  readonly id: string
  readonly api: DbProviderApi
}

interface CatalogModelRow {
  readonly provider: string
  readonly id: string
  readonly context_window: number | null
  readonly context_limit: number | null
  readonly images: number
  readonly enabled: number
}

export const catalogReply = Effect.fn('catalogReply')(function* (sql: SqlClient.SqlClient) {
  const providers = yield* sqlite(
    sql<CatalogProviderRow>`SELECT id, api FROM providers ORDER BY id`,
  )
  const models = yield* sqlite(sql<CatalogModelRow>`
    SELECT provider, id, context_window, context_limit,
      EXISTS(SELECT 1 FROM model_images WHERE model_images.provider = models.provider AND model_images.model = models.id) AS images,
      EXISTS(SELECT 1 FROM model_enabled WHERE model_enabled.provider = models.provider AND model_enabled.model = models.id) AS enabled
    FROM models ORDER BY provider, id
  `)
  const grouped = new Map<string, { id: string; api: ProviderApi; models: Array<ModelInfo> }>()
  for (const provider of providers) {
    grouped.set(provider.id, {
      id: provider.id,
      api: providerApiOut[provider.api],
      models: [],
    })
  }
  for (const model of models) {
    const provider = grouped.get(model.provider)
    if (provider === undefined) continue
    provider.models.push({
      id: model.id,
      context: model.context_window,
      limit: model.context_limit,
      images: model.images === 1,
      enabled: model.enabled === 1,
    })
  }
  return { providers: [...grouped.values()] }
})

type ReasoningValue = 'off' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

interface AgentModelsRow {
  readonly default_provider: string | null
  readonly default_model: string | null
  readonly reasoning: ReasoningValue
  readonly compaction_provider: string | null
  readonly compaction_model: string | null
  readonly compaction_reasoning: ReasoningValue | null
  readonly utility_provider: string | null
  readonly utility_model: string | null
  readonly utility_reasoning: ReasoningValue | null
  readonly decision_provider: string | null
  readonly decision_model: string | null
}

export const agentModelsReply = (sql: SqlClient.SqlClient, agentId: string) =>
  sqlite(sql<AgentModelsRow>`
    SELECT default_provider, default_model, reasoning,
      compaction_provider, compaction_model, compaction_reasoning,
      utility_provider, utility_model, utility_reasoning,
      decision_provider, decision_model
    FROM agent_models WHERE agent_id = ${agentId}
  `).pipe(
    Effect.map(rows => {
      const row = rows[0]
      if (row === undefined) {
        return {
          agentId,
          main: null,
          compaction: null,
          utility: null,
          decision: null,
        } satisfies AgentModels
      }
      const main =
        row.default_provider !== null && row.default_model !== null
          ? {
              provider: row.default_provider,
              model: row.default_model,
              reasoning: row.reasoning,
            }
          : null
      const compaction =
        row.compaction_provider !== null && row.compaction_model !== null
          ? {
              provider: row.compaction_provider,
              model: row.compaction_model,
              reasoning: row.compaction_reasoning ?? row.reasoning,
            }
          : null
      const utility =
        row.utility_provider !== null && row.utility_model !== null
          ? {
              provider: row.utility_provider,
              model: row.utility_model,
              reasoning: row.utility_reasoning ?? 'low',
            }
          : null
      const decision =
        row.decision_provider !== null && row.decision_model !== null
          ? { provider: row.decision_provider, model: row.decision_model }
          : null
      return { agentId, main, compaction, utility, decision } satisfies AgentModels
    }),
  )

interface PluginRuntimeLike {
  readonly status: 'running' | 'starting' | 'stopped' | 'error'
  readonly version: number | null
  readonly instance: string | null
}

const runningUi = (
  enabled: boolean,
  runtime: PluginRuntimeLike | undefined,
  versions: ReadonlyArray<{
    readonly version: number
    readonly hash: string
    readonly ui: boolean
  }>,
) => {
  if (!enabled || runtime?.status !== 'running' || runtime.instance === null) return undefined
  const version = versions.find(candidate => candidate.version === runtime.version && candidate.ui)
  if (version === undefined) return undefined
  return { hash: version.hash, instance: runtime.instance }
}

export const pluginsReply = (plugins: PluginsService, agentId: string) =>
  plugins.list.pipe(
    Effect.mapError(error => error.message),
    Effect.map(entries =>
      entries.map(entry => {
        const agent = entry.agents.find(row => row.agentId === agentId)
        const enabled = agent?.enabled ?? false
        const runtime = agent?.runtime
        const status = enabled ? (runtime?.status ?? 'starting') : 'stopped'
        const ui = runningUi(enabled, runtime, entry.versions)
        return {
          name: entry.name,
          currentVersion: entry.currentVersion,
          versions: entry.versions.map(version => ({
            version: version.version,
            createdAt: version.createdAt,
          })),
          enabled,
          status,
          error: enabled ? (runtime?.error ?? null) : null,
          ui:
            ui === undefined
              ? null
              : `/x/${entry.name}/${agentId}/__ui.js?v=${ui.hash}&r=${encodeURIComponent(ui.instance)}`,
        } satisfies AgentPlugin
      }),
    ),
  )

const CHAT_PAGE = 50

export const chatPage = Effect.fn('chatPage')(function* (
  deps: ApiDeps,
  agentId: string,
  before: number | null,
) {
  const rows = yield* deps.webChat
    .messages(agentId, before ?? undefined, CHAT_PAGE + 1)
    .pipe(Effect.mapError(error => error.message))
  const status = yield* deps.webChat.status(agentId)
  const busy = yield* agentBusy(deps.registry, deps.webChat, agentId)
  return {
    messages: rows.slice(-CHAT_PAGE),
    hasMore: rows.length > CHAT_PAGE,
    working: busy,
    typingUntil: status.typingUntil ?? null,
  } satisfies ChatPage
})
