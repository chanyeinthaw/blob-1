import { temporal, type TemporalInstant, type TemporalPlainDateTime } from './temporal.ts'
import { timezoneNames } from './timezones.ts'

export const nanosecondsPerSecond = 1_000_000_000n

export const validateTimezone = (value: string) => {
  if (!timezoneNames.has(value)) throw new Error(`unknown timezone: ${value}`)
  temporal.PlainDateTime.from({ year: 2024, month: 1, day: 1 }).toZonedDateTime(value, {
    disambiguation: 'reject',
  })
  return value
}

export const instantFromEpochNanoseconds = (nanoseconds: bigint) =>
  temporal.Instant.fromEpochNanoseconds(nanoseconds)

export const instantFromUnixSeconds = (seconds: number | bigint) =>
  instantFromEpochNanoseconds(BigInt(seconds) * nanosecondsPerSecond)

export const unixSecondsFloor = (nanoseconds: bigint) => nanoseconds / nanosecondsPerSecond

export const unixSecondsCeil = (nanoseconds: bigint) => {
  const seconds = nanoseconds / nanosecondsPerSecond
  return nanoseconds % nanosecondsPerSecond === 0n ? seconds : seconds + 1n
}

export const plainDateTime = (
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
) => temporal.PlainDateTime.from({ year, month, day, hour, minute, second })

type CivilResolution =
  | { readonly type: 'single'; readonly instant: TemporalInstant }
  | {
      readonly type: 'ambiguous'
      readonly earlier: TemporalInstant
      readonly later: TemporalInstant
    }
  | { readonly type: 'gap' }

export const resolveCivil = (civil: TemporalPlainDateTime, timezone: string) => {
  const earlierZoned = civil.toZonedDateTime(timezone, { disambiguation: 'earlier' })
  const laterZoned = civil.toZonedDateTime(timezone, { disambiguation: 'later' })
  const earlier = instantFromEpochNanoseconds(earlierZoned.epochNanoseconds)
  const later = instantFromEpochNanoseconds(laterZoned.epochNanoseconds)
  if (earlier.epochNanoseconds === later.epochNanoseconds) {
    const resolution: CivilResolution = { type: 'single', instant: earlier }
    return resolution
  }
  const earlierWall = earlierZoned.toPlainDateTime()
  const laterWall = laterZoned.toPlainDateTime()
  const sameWall = (wall: TemporalPlainDateTime) =>
    wall.year === civil.year &&
    wall.month === civil.month &&
    wall.day === civil.day &&
    wall.hour === civil.hour &&
    wall.minute === civil.minute &&
    wall.second === civil.second
  if (sameWall(earlierWall) && sameWall(laterWall)) {
    const resolution: CivilResolution = { type: 'ambiguous', earlier, later }
    return resolution
  }
  const resolution: CivilResolution = { type: 'gap' }
  return resolution
}

const two = (value: number) => String(value).padStart(2, '0')

export const formatMinute = (instant: TemporalInstant, timezone: string) => {
  const local = instant.toZonedDateTimeISO(timezone)
  return `${local.year}-${two(local.month)}-${two(local.day)} ${two(local.hour)}:${two(local.minute)}`
}

const weekdayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const

export const formatLocalTime = (utcRfc3339: string, timezone: string) => {
  if (!rfc3339Pattern.test(utcRfc3339)) return undefined
  let instant: TemporalInstant
  try {
    instant = temporal.Instant.from(utcRfc3339)
  } catch {
    return undefined
  }
  const local = instant.toZonedDateTimeISO(timezone)
  const weekday = weekdayNames[local.dayOfWeek - 1] ?? 'Mon'
  return `${weekday} ${formatMinute(instant, timezone)} ${timezone}`
}

const rfc3339Pattern =
  /^(?:\d{4})-(?:\d{2})-(?:\d{2})[Tt](?:\d{2}):(?:\d{2}):(?:\d{2})(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})$/

const localTimePattern = /^(\d{4})-(\d{2})-(\d{2})(?:T| )(\d{2}):(\d{2})$/

export const parseTime = (value: string, timezone: string) => {
  if (rfc3339Pattern.test(value)) {
    try {
      return temporal.Instant.from(value)
    } catch {}
  }
  const match = localTimePattern.exec(value)
  if (match === null) throw new Error(`invalid time: ${value}`)
  const [, year, month, day, hour, minute] = match
  const civil = temporal.PlainDateTime.from(
    {
      year: Number(year),
      month: Number(month),
      day: Number(day),
      hour: Number(hour),
      minute: Number(minute),
      second: 0,
    },
    { overflow: 'reject' },
  )
  const resolution = resolveCivil(civil, timezone)
  if (resolution.type !== 'single') {
    throw new Error('local time is ambiguous or does not exist')
  }
  return resolution.instant
}

export const weekdayName = (date: TemporalPlainDateTime) =>
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'][date.dayOfWeek - 1] ?? 'mon'
