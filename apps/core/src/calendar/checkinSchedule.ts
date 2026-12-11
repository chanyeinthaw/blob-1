import { Clock, Effect, Schema } from 'effect'

import type { Checkin } from './store.ts'
import type { TemporalInstant } from './temporal.ts'
import {
  instantFromEpochNanoseconds,
  plainDateTime,
  resolveCivil,
  unixSecondsFloor,
  validateTimezone,
  weekdayName,
} from './time.ts'

class CheckinTimeError extends Schema.TaggedError<
  CheckinTimeError,
  { readonly brand: unique symbol }
>()('CheckinTimeError', {}) {}

export const nextCheckin = (config: Checkin, timezone: string, after: TemporalInstant) => {
  if (config.every <= 0 || config.startHour >= config.endHour || config.endHour > 24) {
    return undefined
  }
  validateTimezone(timezone)
  const zoned = after.toZonedDateTimeISO(timezone)
  const firstDate = plainDateTime(zoned.year, zoned.month, zoned.day, 0, 0, 0)
  let next: bigint | undefined

  for (let day = 0; day <= 8; day += 1) {
    const date = firstDate.add({ days: day })
    if (!config.days.split(',').includes(weekdayName(date))) continue
    let seconds = config.startHour * 3600
    const end = config.endHour * 3600
    while (seconds < end) {
      const local = date.add({ seconds })
      const resolution = resolveCivil(local, timezone)
      const consider = (candidate: TemporalInstant) => {
        const nanoseconds = candidate.epochNanoseconds
        if (nanoseconds > after.epochNanoseconds && (next === undefined || nanoseconds < next)) {
          next = nanoseconds
        }
      }
      if (resolution.type === 'single') consider(resolution.instant)
      else if (resolution.type === 'ambiguous') {
        consider(resolution.earlier)
        consider(resolution.later)
      }
      seconds += config.every
    }
  }
  return next === undefined ? undefined : instantFromEpochNanoseconds(next)
}

export const nextCheckinTimestamp = Effect.fn('CheckinSchedule.nextCheckinTimestamp')(function* (
  config: Checkin,
  timezone: string,
) {
  const now = yield* Clock.currentTimeNanos
  return yield* Effect.try({
    try: () => {
      const next = nextCheckin(config, timezone, instantFromEpochNanoseconds(now))
      return next === undefined ? undefined : Number(unixSecondsFloor(next.epochNanoseconds))
    },
    catch: () => new CheckinTimeError({}),
  }).pipe(Effect.orElseSucceed(() => undefined))
})
