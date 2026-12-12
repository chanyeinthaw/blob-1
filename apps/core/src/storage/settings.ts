import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import type {
  UsageTotals,
  UsageKindBucket,
  UsageDayBucket,
  UsageModelBucket,
} from '@blob-1/contracts'
import { now, problem } from '../shared/services.ts'

const defaultInstructions = '# Identity\n\nYou are Blob-1'

export const timezone = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return (yield* sql<{ timezone: string }>`select timezone from clock`)[0]?.timezone ?? 'UTC'
})
export const instructions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* sql<{ text: string }>`select text from instructions`
  return { text: row?.text ?? defaultInstructions, isDefault: !row }
})
export const general = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* sql<{ auto_respond: number }>`select auto_respond from settings`
  return {
    timezone: yield* timezone,
    instructions: yield* instructions,
    autoRespond: !!row?.auto_respond,
    hasUtilityModel:
      !!(yield* sql`select 1 from bot_models where bot_id='default' and utility_model is not null`)
        .length,
    webHome: !!(yield* sql`select 1 from homes where messenger='web'`).length,
  }
})
export const usage = Effect.fn('usage')(function* (window = 7) {
  const days = Math.min(365, Math.max(1, Math.trunc(window)))
  const sql = yield* SqlClient.SqlClient
  const start = (yield* now) - days * 86400
  const sum = sql`count(*) calls,coalesce(sum(input_tokens),0) inputTokens,coalesce(sum(cached_tokens),0) cachedTokens,coalesce(sum(output_tokens),0) outputTokens from usage_events where ts>=${start}`
  const [totals] = yield* sql<UsageTotals>`select ${sum}`
  if (!totals) return yield* problem('Cannot read usage')
  return {
    days,
    totals,
    byKind: yield* sql<UsageKindBucket>`select kind,${sum} group by kind`,
    byModel: yield* sql<UsageModelBucket>`select provider,model,${sum} group by provider,model`,
    daily:
      yield* sql<UsageDayBucket>`select date(ts,'unixepoch') day,${sum} group by day order by day`,
  }
})
