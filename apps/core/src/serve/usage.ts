import { Clock, Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'

import { UsageReporter, type UsageReport } from '../models/index.ts'
import { storeError } from '../store/errors.ts'

export const usageReporter = (sql: SqlClient.SqlClient, agentId: string) =>
  UsageReporter.of({
    report: Effect.fn('UsageReporter.report')(
      function* (report: UsageReport) {
        const ms = yield* Clock.currentTimeMillis
        yield* sql`
          INSERT INTO usage_events (agent_id, ts, kind, provider, model, input_tokens, cached_tokens, output_tokens)
          VALUES (${agentId}, ${Math.floor(ms / 1000)}, ${report.kind}, ${report.provider}, ${report.model}, ${report.usage.input + report.usage.cacheWrite}, ${report.usage.cacheRead}, ${report.usage.output})
        `.pipe(Effect.mapError(storeError('UsageReporter.report')))
      },
      Effect.catch(error => Effect.logWarning(`usage report failed: ${error.message}`)),
    ),
  })

export const usageReporterLayer = (agentId: string) =>
  Layer.effect(
    UsageReporter,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      return usageReporter(sql, agentId)
    }),
  )
