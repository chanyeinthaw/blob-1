import { Schema } from 'effect'

export const UsageKind = Schema.Literals(['chat', 'task', 'utility', 'compaction'])
export type UsageKind = typeof UsageKind.Type

export const UsageTotals = Schema.Struct({
  calls: Schema.Finite,
  inputTokens: Schema.Finite,
  cachedTokens: Schema.Finite,
  outputTokens: Schema.Finite,
})
export type UsageTotals = typeof UsageTotals.Type

export const UsageKindBucket = Schema.Struct({
  kind: UsageKind,
  calls: Schema.Finite,
  inputTokens: Schema.Finite,
  cachedTokens: Schema.Finite,
  outputTokens: Schema.Finite,
})
export type UsageKindBucket = typeof UsageKindBucket.Type

export const UsageModelBucket = Schema.Struct({
  provider: Schema.String,
  model: Schema.String,
  calls: Schema.Finite,
  inputTokens: Schema.Finite,
  cachedTokens: Schema.Finite,
  outputTokens: Schema.Finite,
})
export type UsageModelBucket = typeof UsageModelBucket.Type

export const UsageDayBucket = Schema.Struct({
  day: Schema.String,
  calls: Schema.Finite,
  inputTokens: Schema.Finite,
  cachedTokens: Schema.Finite,
  outputTokens: Schema.Finite,
})
export type UsageDayBucket = typeof UsageDayBucket.Type

export const UsageSummary = Schema.Struct({
  days: Schema.Finite,
  totals: UsageTotals,
  byKind: Schema.Array(UsageKindBucket),
  byModel: Schema.Array(UsageModelBucket),
  daily: Schema.Array(UsageDayBucket),
})
export type UsageSummary = typeof UsageSummary.Type

export const usageRequests = {
  'usage.get': {
    request: Schema.Struct({ days: Schema.optional(Schema.Finite) }),
    reply: UsageSummary,
  },
} as const
