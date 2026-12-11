/* oxlint-disable eslint/complexity -- Rust-compatible status formatting composes optional role slots and usage buckets in one pass. */
import { Clock, Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'

import { storeError } from '../store/errors.ts'
import { ToolError, type Tool, type ToolContext } from '../toolkit/Tool.ts'
import { asToolError, decodeToolArguments } from './shared.ts'

const StatusInput = Schema.Struct({
  since_hours: Schema.optionalKey(Schema.Int),
})

interface AgentRow {
  readonly name: string
}

interface AgentModelsRow {
  readonly default_provider: string | null
  readonly default_model: string | null
  readonly reasoning: string
  readonly compaction_provider: string | null
  readonly compaction_model: string | null
  readonly utility_provider: string | null
  readonly utility_model: string | null
  readonly decision_provider: string | null
  readonly decision_model: string | null
}

interface UsageTotalsRow {
  readonly calls: number
  readonly input_tokens: number
  readonly cached_tokens: number
  readonly output_tokens: number
}

interface UsageKindRow extends UsageTotalsRow {
  readonly kind: string
}

const modelLine = (label: string, provider: string | null, model: string | null) =>
  `${label}=${provider === null || model === null ? 'default' : `${provider}/${model}`}`

export const statusTool = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  const run = Effect.fn('StatusTool.run')(function* (args: string, context: ToolContext) {
    const input = yield* decodeToolArguments('status', StatusInput, args)
    const sinceHours = input.since_hours ?? 24
    if (sinceHours < 1 || sinceHours > 8760) {
      return yield* new ToolError({ message: 'since_hours must be between 1 and 8760' })
    }
    const now = yield* Clock.currentTimeMillis
    const since = Math.floor(now / 1000) - sinceHours * 3600

    const agents = yield* sql<AgentRow>`
      SELECT name FROM agents
      WHERE id = ${context.agentId}
    `.pipe(Effect.mapError(storeError('StatusTool.status')), Effect.mapError(asToolError))
    const agent = agents[0]
    if (agent === undefined) {
      return yield* new ToolError({ message: `unknown agent ${context.agentId}` })
    }

    const modelRows = yield* sql<AgentModelsRow>`
      SELECT default_provider, default_model, reasoning, compaction_provider, compaction_model,
             utility_provider, utility_model, decision_provider, decision_model
      FROM agent_models
      WHERE agent_id = ${context.agentId}
    `.pipe(Effect.mapError(storeError('StatusTool.status')), Effect.mapError(asToolError))
    const totalRows = yield* sql<UsageTotalsRow>`
      SELECT COUNT(*) AS calls, COALESCE(SUM(input_tokens), 0) AS input_tokens,
             COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
             COALESCE(SUM(output_tokens), 0) AS output_tokens
      FROM usage_events
      WHERE agent_id = ${context.agentId} AND ts >= ${since}
    `.pipe(Effect.mapError(storeError('StatusTool.status')), Effect.mapError(asToolError))
    const byKind = yield* sql<UsageKindRow>`
      SELECT kind, COUNT(*) AS calls, COALESCE(SUM(input_tokens), 0) AS input_tokens,
             COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
             COALESCE(SUM(output_tokens), 0) AS output_tokens
      FROM usage_events
      WHERE agent_id = ${context.agentId} AND ts >= ${since}
      GROUP BY kind ORDER BY kind
    `.pipe(Effect.mapError(storeError('StatusTool.status')), Effect.mapError(asToolError))

    const models = modelRows[0]
    const mainProvider = models?.default_provider ?? null
    const mainModel = models?.default_model ?? null
    const compactionProvider = models?.compaction_provider ?? null
    const compactionModel = models?.compaction_model ?? null
    const utilityProvider = models?.utility_provider ?? null
    const utilityModel = models?.utility_model ?? null
    const decisionProvider = models?.decision_provider ?? null
    const decisionModel = models?.decision_model ?? null
    const usage = totalRows[0] ?? {
      calls: 0,
      input_tokens: 0,
      cached_tokens: 0,
      output_tokens: 0,
    }
    const decision =
      decisionProvider === null || decisionModel === null
        ? ''
        : ` ${modelLine('decision', decisionProvider, decisionModel)}`
    const lines = [
      `bot: ${agent.name} (${context.agentId})`,
      `models: ${modelLine('main', mainProvider, mainModel)} reasoning=${models?.reasoning ?? 'medium'} ${modelLine('compaction', compactionProvider, compactionModel)} ${modelLine('utility', utilityProvider, utilityModel)}${decision}`,
      `usage last ${sinceHours}h: ${usage.calls} calls, ${usage.input_tokens} input tokens (${usage.cached_tokens} cached), ${usage.output_tokens} output tokens`,
    ]
    for (const bucket of byKind) {
      lines.push(
        `  ${bucket.kind}: ${bucket.calls} calls, ${bucket.input_tokens} in/${bucket.output_tokens} out`,
      )
    }
    return { content: lines.join('\n') }
  })

  return {
    spec: {
      name: 'status',
      description:
        "Show this bot's recent status, activity, usage and problems over the requested lookback window.",
      inputSchema:
        '{"type":"object","properties":{"since_hours":{"type":"integer","minimum":1,"maximum":8760,"description":"Lookback window in hours (default 24, maximum 8760 = one year)"}}}',
    },
    scopes: ['chat'],
    run,
  } satisfies Tool
})
