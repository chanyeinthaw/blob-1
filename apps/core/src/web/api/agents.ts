import type {
  GeneralSettings,
  Instructions as InstructionsPayload,
  RequestPayload,
  UsageSummary,
} from '@blob-1/contracts'
import { Clock, Effect } from 'effect'

import { DEFAULT_INSTRUCTIONS } from '../../loops/prompt.ts'
import { agentsReply, requireAgent, sqlite } from './data.ts'
import type { HandlerDeps } from './typesInternal.ts'

const nowSeconds = Clock.currentTimeMillis.pipe(Effect.map(ms => Math.floor(ms / 1000)))
const nowMillis = Clock.currentTimeMillis

const validAgentId = (id: string) => /^[a-z0-9][a-z0-9-]{0,31}$/.test(id)

const validAgentName = (name: string) => name.length > 0 && [...name].length <= 64

export const listAgents = (deps: HandlerDeps) => () => agentsReply(deps)

export const createAgent = (deps: HandlerDeps) =>
  Effect.fn('WebApi.createAgent')(function* (payload: RequestPayload<'agents.create'>) {
    const id = payload.id.trim()
    const name = payload.name.trim()
    if (!validAgentId(id)) {
      return yield* Effect.fail(
        "Agent ID must be 1-32 lowercase letters, digits, or '-' (starting with a letter or digit)",
      )
    }
    if (id === 'default') return yield* Effect.fail("Agent ID 'default' is reserved")
    if (!validAgentName(name)) return yield* Effect.fail('Agent name must be 1-64 characters')
    const existing = yield* sqlite(
      deps.sql<{ readonly x: number }>`SELECT 1 AS x FROM agents WHERE id = ${id}`,
    )
    if (existing.length !== 0) return yield* Effect.fail(`Agent ${id} already exists`)
    const createdAt = yield* nowMillis
    yield* sqlite(
      deps.sql.withTransaction(
        Effect.gen(function* () {
          yield* deps.sql`
            INSERT INTO agents (id, name, enabled, created_at)
            VALUES (${id}, ${name}, 1, ${createdAt})
          `
          yield* deps.sql`
            INSERT INTO instructions (agent_id, id, text)
            VALUES (${id}, 1, ${`# Identity\n\nYou are ${name}`})
          `
        }),
      ),
    )
    return yield* agentsReply(deps)
  })

const updateAgentRow = Effect.fn('WebApi.updateAgentRow')(function* (
  deps: HandlerDeps,
  id: string,
  name: string | null | undefined,
  enabled: boolean | null | undefined,
) {
  if (name !== undefined && name !== null) {
    const trimmed = name.trim()
    if (!validAgentName(trimmed)) return yield* Effect.fail('Agent name must be 1-64 characters')
    yield* sqlite(deps.sql`UPDATE agents SET name = ${trimmed} WHERE id = ${id}`)
  }
  if (enabled !== undefined && enabled !== null) {
    yield* sqlite(deps.sql`UPDATE agents SET enabled = ${enabled ? 1 : 0} WHERE id = ${id}`)
  }
})

export const renameAgent = (deps: HandlerDeps) =>
  Effect.fn('WebApi.renameAgent')(function* (payload: RequestPayload<'agents.rename'>) {
    yield* requireAgent(deps.sql, payload.id)
    yield* updateAgentRow(deps, payload.id, payload.name, undefined)
    return yield* agentsReply(deps)
  })

export const updateAgent = (deps: HandlerDeps) =>
  Effect.fn('WebApi.updateAgent')(function* (payload: RequestPayload<'agents.update'>) {
    yield* requireAgent(deps.sql, payload.id)
    yield* updateAgentRow(deps, payload.id, payload.name, payload.enabled)
    return yield* agentsReply(deps)
  })

export const removeAgent = (deps: HandlerDeps) =>
  Effect.fn('WebApi.removeAgent')(function* (payload: RequestPayload<'agents.remove'>) {
    if (payload.id === 'default') return yield* Effect.fail('cannot remove the default agent')
    yield* requireAgent(deps.sql, payload.id)
    yield* sqlite(deps.sql`DELETE FROM agents WHERE id = ${payload.id}`)
    yield* deps.fs
      .remove(`${deps.dataDir}/agents/${payload.id}`, { recursive: true, force: true })
      .pipe(Effect.mapError(error => error.message))
    return yield* agentsReply(deps)
  })

interface UtilityRow {
  readonly utility_model: string | null
  readonly decision_model: string | null
}

const generalReply = Effect.fn('WebApi.generalReply')(function* (
  deps: HandlerDeps,
  agentId: string,
) {
  const models = yield* sqlite(deps.sql<UtilityRow>`
    SELECT utility_model, decision_model FROM agent_models
    WHERE agent_id = ${agentId}
  `)
  const homes = yield* sqlite(deps.sql<{ readonly x: number }>`
    SELECT 1 AS x FROM homes
    WHERE agent_id = ${agentId} AND messenger = 'web'
  `)
  const model = models[0]
  return {
    hasUtilityModel:
      model !== undefined && (model.utility_model !== null || model.decision_model !== null),
    webHome: homes.length !== 0,
  } satisfies GeneralSettings
})

export const getGeneral = (deps: HandlerDeps) =>
  Effect.fn('WebApi.getGeneral')(function* (payload: RequestPayload<'general.get'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    return yield* generalReply(deps, payload.agentId)
  })

export const setWebHome = (deps: HandlerDeps) =>
  Effect.fn('WebApi.setWebHome')(function* (payload: RequestPayload<'general.setWebHome'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    yield* sqlite(
      payload.enabled
        ? deps.sql`
          INSERT OR REPLACE INTO homes (agent_id, messenger, target)
          VALUES (${payload.agentId}, 'web', 'dm:owner')
        `
        : deps.sql`
          DELETE FROM homes
          WHERE agent_id = ${payload.agentId} AND messenger = 'web'
        `,
    )
    return yield* generalReply(deps, payload.agentId)
  })

const instructionsReply = Effect.fn('WebApi.instructionsReply')(function* (
  deps: HandlerDeps,
  agentId: string,
) {
  const rows = yield* sqlite(deps.sql<{ readonly text: string }>`
    SELECT text FROM instructions
    WHERE agent_id = ${agentId} AND id = 1
  `)
  const row = rows[0]
  return {
    text: row?.text ?? DEFAULT_INSTRUCTIONS,
    isDefault: row === undefined,
  } satisfies InstructionsPayload
})

export const getInstructions = (deps: HandlerDeps) =>
  Effect.fn('WebApi.getInstructions')(function* (payload: RequestPayload<'instructions.get'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    return yield* instructionsReply(deps, payload.agentId)
  })

export const setInstructions = (deps: HandlerDeps) =>
  Effect.fn('WebApi.setInstructions')(function* (payload: RequestPayload<'instructions.set'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    if (payload.text.trim() === '') return yield* Effect.fail('Instructions cannot be blank')
    yield* sqlite(deps.sql`
      INSERT OR REPLACE INTO instructions (agent_id, id, text)
      VALUES (${payload.agentId}, 1, ${payload.text})
    `)
    return yield* instructionsReply(deps, payload.agentId)
  })

export const resetInstructions = (deps: HandlerDeps) =>
  Effect.fn('WebApi.resetInstructions')(function* (payload: RequestPayload<'instructions.reset'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    yield* sqlite(deps.sql`
      DELETE FROM instructions
      WHERE agent_id = ${payload.agentId} AND id = 1
    `)
    return yield* instructionsReply(deps, payload.agentId)
  })

interface TotalsRow {
  readonly calls: number
  readonly input_tokens: number
  readonly cached_tokens: number
  readonly output_tokens: number
}

const totals = (row: TotalsRow | undefined) => ({
  calls: row?.calls ?? 0,
  inputTokens: row?.input_tokens ?? 0,
  cachedTokens: row?.cached_tokens ?? 0,
  outputTokens: row?.output_tokens ?? 0,
})

export const getUsage = (deps: HandlerDeps) =>
  Effect.fn('WebApi.getUsage')(function* (payload: RequestPayload<'usage.get'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    const days = Math.min(90, Math.max(1, Math.floor(payload.days)))
    const now = yield* nowSeconds
    const since = now - days * 86_400
    const totalRows = yield* sqlite(deps.sql<TotalsRow>`
      SELECT COUNT(*) AS calls, COALESCE(SUM(input_tokens), 0) AS input_tokens,
        COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
        COALESCE(SUM(output_tokens), 0) AS output_tokens
      FROM usage_events
      WHERE agent_id = ${payload.agentId} AND ts >= ${since}
    `)
    const byKindRows = yield* sqlite(deps.sql<
      TotalsRow & { readonly kind: UsageSummary['byKind'][number]['kind'] }
    >`
      SELECT kind, COUNT(*) AS calls, COALESCE(SUM(input_tokens), 0) AS input_tokens,
        COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
        COALESCE(SUM(output_tokens), 0) AS output_tokens
      FROM usage_events
      WHERE agent_id = ${payload.agentId} AND ts >= ${since}
      GROUP BY kind
      ORDER BY SUM(input_tokens) DESC, kind ASC
    `)
    const byModelRows = yield* sqlite(deps.sql<
      TotalsRow & { readonly provider: string; readonly model: string }
    >`
      SELECT provider, model, COUNT(*) AS calls, COALESCE(SUM(input_tokens), 0) AS input_tokens,
        COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
        COALESCE(SUM(output_tokens), 0) AS output_tokens
      FROM usage_events
      WHERE agent_id = ${payload.agentId} AND ts >= ${since}
      GROUP BY provider, model
      ORDER BY (SUM(input_tokens) + SUM(output_tokens)) DESC, provider ASC, model ASC
    `)
    const dailyRows = yield* sqlite(deps.sql<TotalsRow & { readonly day: string }>`
      SELECT strftime('%Y-%m-%d', ts, 'unixepoch') AS day,
        COUNT(*) AS calls, COALESCE(SUM(input_tokens), 0) AS input_tokens,
        COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
        COALESCE(SUM(output_tokens), 0) AS output_tokens
      FROM usage_events
      WHERE agent_id = ${payload.agentId} AND ts >= ${since}
      GROUP BY day
      ORDER BY day ASC
    `)
    return {
      days,
      totals: totals(totalRows[0]),
      byKind: byKindRows.map(row => ({ kind: row.kind, ...totals(row) })),
      byModel: byModelRows.map(row => ({
        provider: row.provider,
        model: row.model,
        ...totals(row),
      })),
      daily: dailyRows.map(row => ({ day: row.day, ...totals(row) })),
    } satisfies UsageSummary
  })

export type AgentsHandlers = {
  readonly 'agents.list': ReturnType<typeof listAgents>
  readonly 'agents.create': ReturnType<typeof createAgent>
  readonly 'agents.rename': ReturnType<typeof renameAgent>
  readonly 'agents.update': ReturnType<typeof updateAgent>
  readonly 'agents.remove': ReturnType<typeof removeAgent>
  readonly 'general.get': ReturnType<typeof getGeneral>
  readonly 'general.setWebHome': ReturnType<typeof setWebHome>
  readonly 'instructions.get': ReturnType<typeof getInstructions>
  readonly 'instructions.set': ReturnType<typeof setInstructions>
  readonly 'instructions.reset': ReturnType<typeof resetInstructions>
  readonly 'usage.get': ReturnType<typeof getUsage>
}

export const agentsHandlers = (deps: HandlerDeps): AgentsHandlers => ({
  'agents.list': listAgents(deps),
  'agents.create': createAgent(deps),
  'agents.rename': renameAgent(deps),
  'agents.update': updateAgent(deps),
  'agents.remove': removeAgent(deps),
  'general.get': getGeneral(deps),
  'general.setWebHome': setWebHome(deps),
  'instructions.get': getInstructions(deps),
  'instructions.set': setInstructions(deps),
  'instructions.reset': resetInstructions(deps),
  'usage.get': getUsage(deps),
})
