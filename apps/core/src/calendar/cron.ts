/* oxlint-disable eslint/complexity -- The cron parser and wall-clock walker are intentionally ported branch-for-branch from croner. */
import {
  instantFromEpochNanoseconds,
  nanosecondsPerSecond,
  plainDateTime,
  resolveCivil,
  validateTimezone,
} from './time.ts'
import type { TemporalInstant, TemporalPlainDateTime } from './temporal.ts'

const ALL_BIT = 1
const NTH_1ST_BIT = 1 << 1
const NTH_2ND_BIT = 1 << 2
const NTH_3RD_BIT = 1 << 3
const NTH_4TH_BIT = 1 << 4
const NTH_5TH_BIT = 1 << 5
const NTH_ALL = NTH_1ST_BIT | NTH_2ND_BIT | NTH_3RD_BIT | NTH_4TH_BIT | NTH_5TH_BIT
const LAST_BIT = 1 << 6
const CLOSEST_WEEKDAY_BIT = 1 << 7

const YEAR_LOWER_LIMIT = 1
const YEAR_UPPER_LIMIT = 5000
const MAX_SEARCH_ITERATIONS = 366 * 24 * 60 * 60
const MAX_GAP_SEARCH_SECONDS = 3600 * 2
const MAX_OVERLAP_SECONDS = 24 * 60 * 60

const cronError = (message: string) => new Error(message)

interface CronComponent {
  readonly min: number
  readonly max: number
  readonly features: number
  readonly bits: Array<number>
  enabledFeatures: number
  step: number
  fromWildcard: boolean
}

const component = (min: number, max: number, features: number) => ({
  min,
  max,
  features: features | ALL_BIT | LAST_BIT,
  bits: Array.from({ length: max + 1 }, () => 0),
  enabledFeatures: 0,
  step: 1,
  fromWildcard: false,
})

const setBit = (target: CronComponent, position: number, bit: number) => {
  if (position < target.min || position > target.max) {
    throw cronError(
      `Position ${position} is out of bounds for the current range (${target.min}-${target.max}).`,
    )
  }
  if ((target.features & bit) !== bit) {
    throw cronError(`Bit ${bit} is not supported by the current features ${target.features}.`)
  }
  target.bits[position] = (target.bits[position] ?? 0) | bit
}

const unsetBit = (target: CronComponent, position: number, bit: number) => {
  if (position < target.min || position > target.max) {
    throw cronError(
      `Position ${position} is out of bounds for the current range (${target.min}-${target.max}).`,
    )
  }
  target.bits[position] = (target.bits[position] ?? 0) & ~bit
}

const isBitSet = (target: CronComponent, position: number, bit: number) => {
  if (position < target.min || position > target.max) {
    throw cronError(
      `Position ${position} is out of bounds for the current range (${target.min}-${target.max}).`,
    )
  }
  return ((target.bits[position] ?? 0) & bit) !== 0
}

const enableFeature = (target: CronComponent, feature: number) => {
  if ((target.features & feature) !== feature) {
    throw cronError(
      `Feature ${feature} is not supported by the current features ${target.features}.`,
    )
  }
  target.enabledFeatures |= feature
}

const featureEnabled = (target: CronComponent, feature: number) =>
  (target.enabledFeatures & feature) === feature

const nthBit = (value: string) => {
  if (value.endsWith('L')) return LAST_BIT
  const nthPosition = value.indexOf('#')
  if (nthPosition === -1) return ALL_BIT
  const nth = Number(value.slice(nthPosition + 1))
  if (!Number.isInteger(nth) || nth < 1 || nth > 5) {
    throw cronError('Nth specifier out of bounds.')
  }
  return [NTH_1ST_BIT, NTH_2ND_BIT, NTH_3RD_BIT, NTH_4TH_BIT, NTH_5TH_BIT][nth - 1] ?? ALL_BIT
}

const stripNthPart = (value: string) => value.split('#')[0] ?? ''

const parseInteger = (value: string, message: string) => {
  if (!/^\d+$/.test(value)) throw cronError(message)
  return Number(value)
}

const handleClosestWeekday = (target: CronComponent, value: string) => {
  const dayPosition = value.indexOf('W')
  if (dayPosition === -1) {
    handleNumber(target, value)
    return
  }
  const dayText = value.slice(0, dayPosition)
  if (dayText === 'L') {
    enableFeature(target, LAST_BIT)
    enableFeature(target, CLOSEST_WEEKDAY_BIT)
    return
  }
  const day = parseInteger(dayText, 'Invalid day for closest weekday.')
  if (day < target.min || day > target.max) {
    throw cronError('Day for closest weekday out of bounds.')
  }
  setBit(target, day, CLOSEST_WEEKDAY_BIT)
}

const handleRange = (target: CronComponent, range: string) => {
  const bit = nthBit(range)
  const parts = stripNthPart(range)
    .split('-')
    .map(part => part.trim())
  if (parts.length !== 2) throw cronError('Invalid range syntax.')
  const start = parseInteger(parts[0] ?? '', 'Invalid start of range.')
  const end = parseInteger(parts[1] ?? '', 'Invalid end of range.')
  if (start > end || start < target.min || end > target.max) {
    throw cronError('Range out of bounds.')
  }
  for (let value = start; value <= end; value += 1) setBit(target, value, bit)
}

function handleNumber(target: CronComponent, value: string) {
  const bit = nthBit(value)
  const number = parseInteger(stripNthPart(value), 'Invalid number.')
  if (number < target.min || number > target.max) throw cronError('Number out of bounds.')
  setBit(target, number, bit)
}

const handleStepping = (target: CronComponent, steppedRange: string) => {
  const bit = nthBit(steppedRange)
  const parts = stripNthPart(steppedRange).split('/')
  if (parts.length !== 2) throw cronError('Invalid stepped range syntax.')
  const rangePart = parts[0] ?? ''
  const stepText = parts[1] ?? ''
  const step = parseInteger(stepText, 'Invalid step.')
  target.step = step
  if (step === 0) throw cronError('Step cannot be zero.')

  let start: number
  let end: number
  if (rangePart === '*') {
    target.fromWildcard = true
    start = target.min
    end = target.max
  } else if (rangePart.includes('-')) {
    const bounds = rangePart.split('-')
    if (bounds.length !== 2) throw cronError('Invalid range syntax in stepping.')
    start = parseInteger(bounds[0] ?? '', 'Invalid range start.')
    end = parseInteger(bounds[1] ?? '', 'Invalid range end.')
  } else if (rangePart === '') {
    throw cronError(
      `Invalid step syntax: omitting the starting point like "/${stepText}" is not allowed. Use "*/${stepText}" for wildcard steps or "X-Y/${stepText}" for range steps.`,
    )
  } else {
    throw cronError(
      `Invalid step syntax: single number steps like "${rangePart}/${stepText}" are not allowed. Use "*/${stepText}" for wildcard steps or "X-Y/${stepText}" for range steps.`,
    )
  }

  if (start < target.min || end > target.max || start > end) {
    throw cronError('Range is out of bounds in stepping.')
  }
  for (let value = start; value <= end; value += step) setBit(target, value, bit)
}

const parseComponent = (target: CronComponent, field: string) => {
  if (field === '*') {
    target.fromWildcard = true
    for (let value = target.min; value <= target.max; value += 1) setBit(target, value, ALL_BIT)
    return
  }

  for (const part of field.split(',')) {
    const trimmed = part.trim()
    if (trimmed === '') continue
    let parsed = trimmed
    if (parsed.includes('/')) handleStepping(target, parsed)
    else if (parsed.includes('-')) handleRange(target, parsed)
    else if (parsed.includes('W')) handleClosestWeekday(target, parsed)
    else if (parsed === 'L') enableFeature(target, LAST_BIT)
    else {
      if (parsed.endsWith('L') && !parsed.includes('#')) parsed = parsed.replace('L', '#L')
      if (parsed.includes('#') && (target.features & NTH_ALL) !== NTH_ALL) {
        throw cronError('Nth specifier # not allowed in the current field.')
      }
      if (parsed.includes('L') && (target.features & NTH_ALL) !== NTH_ALL) {
        throw cronError('L not allowed in the current field.')
      }
      handleNumber(target, parsed)
    }
  }
}

interface CronPattern {
  readonly seconds: CronComponent
  readonly minutes: CronComponent
  readonly hours: CronComponent
  readonly days: CronComponent
  readonly months: CronComponent
  readonly daysOfWeek: CronComponent
  readonly years: CronComponent
  readonly starDom: boolean
  readonly starDow: boolean
  readonly domAndDow: boolean
}

const replaceAlphaWeekdays = (pattern: string) => {
  let replaced = pattern
  for (const [nickname, value] of [
    ['-SUN', '-7'],
    ['SUN', '0'],
    ['MON', '1'],
    ['TUE', '2'],
    ['WED', '3'],
    ['THU', '4'],
    ['FRI', '5'],
    ['SAT', '6'],
  ] as const) {
    replaced = replaced.replaceAll(nickname, value)
  }
  return replaced
}

const replaceAlphaMonths = (pattern: string) => {
  let replaced = pattern
  for (const [nickname, value] of [
    ['JAN', '1'],
    ['FEB', '2'],
    ['MAR', '3'],
    ['APR', '4'],
    ['MAY', '5'],
    ['JUN', '6'],
    ['JUL', '7'],
    ['AUG', '8'],
    ['SEP', '9'],
    ['OCT', '10'],
    ['NOV', '11'],
    ['DEC', '12'],
  ] as const) {
    replaced = replaced.replaceAll(nickname, value)
  }
  return replaced
}

const baseCronCharacters = new Set('*/0123456789,-')

const validateCharacters = (parts: ReadonlyArray<string>) => {
  for (const [index, part] of parts.entries()) {
    const additional = index === 3 ? 'LW?' : index === 5 ? '#L?' : ''
    for (const character of part) {
      if (!baseCronCharacters.has(character) && !additional.includes(character)) {
        throw cronError(`Invalid character '${character}' in pattern.`)
      }
    }
  }
}

const parseCron = (pattern: string) => {
  if (
    pattern
      .trim()
      .split(/\s+/)
      .filter(part => part !== '').length !== 5
  ) {
    throw cronError('cron must have five fields')
  }
  let upper = pattern.toUpperCase().trim()
  upper = replaceAlphaMonths(replaceAlphaWeekdays(upper))
  const fields = upper.split(/\s+/).filter(part => part !== '')
  const parts = ['0', ...fields, '*']
  if ((parts[3] ?? '').includes('?')) parts[3] = (parts[3] ?? '').replaceAll('?', '*')
  if ((parts[5] ?? '').includes('?')) parts[5] = (parts[5] ?? '').replaceAll('?', '*')

  let domAndDow = false
  if ((parts[5] ?? '').startsWith('+')) {
    domAndDow = true
    parts[5] = (parts[5] ?? '').slice(1)
  }
  validateCharacters(parts)

  const seconds = component(0, 59, 0)
  const minutes = component(0, 59, 0)
  const hours = component(0, 23, 0)
  const days = component(1, 31, LAST_BIT | CLOSEST_WEEKDAY_BIT)
  const months = component(1, 12, 0)
  const daysOfWeek = component(0, 7, LAST_BIT | NTH_ALL)
  const years = component(YEAR_LOWER_LIMIT, YEAR_UPPER_LIMIT, 0)
  parseComponent(seconds, parts[0] ?? '')
  parseComponent(minutes, parts[1] ?? '')
  parseComponent(hours, parts[2] ?? '')
  parseComponent(days, parts[3] ?? '')
  parseComponent(months, parts[4] ?? '')
  parseComponent(daysOfWeek, parts[5] ?? '')
  parseComponent(years, parts[6] ?? '')

  for (const bit of [
    ALL_BIT,
    NTH_1ST_BIT,
    NTH_2ND_BIT,
    NTH_3RD_BIT,
    NTH_4TH_BIT,
    NTH_5TH_BIT,
    LAST_BIT,
  ]) {
    if (isBitSet(daysOfWeek, 7, bit)) {
      unsetBit(daysOfWeek, 7, bit)
      setBit(daysOfWeek, 0, bit)
    }
  }

  return {
    seconds,
    minutes,
    hours,
    days,
    months,
    daysOfWeek,
    years,
    starDom: parts[3] === '*',
    starDow: parts[5] === '*',
    domAndDow,
  } satisfies CronPattern
}

const shiftWeekday = (weekday: number, days: number) => (((weekday + days) % 7) + 7) % 7

const daysInMonth = (year: number, month: number) =>
  [
    31,
    year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ][month - 1] ?? 31

const nthWeekdayBit = (day: number) => {
  const nth = Math.floor((day - 1) / 7)
  return [NTH_1ST_BIT, NTH_2ND_BIT, NTH_3RD_BIT, NTH_4TH_BIT, NTH_5TH_BIT][nth]
}

const lastWeekdayOfMonth = (monthLength: number, lastWeekday: number) => {
  if (lastWeekday === 6) return monthLength - 1
  if (lastWeekday === 0) return monthLength - 2
  return monthLength
}

const closestWeekday = (
  pattern: CronPattern,
  monthLength: number,
  day: number,
  weekday: number,
) => {
  const first = Math.max(day - 2, 1)
  const last = Math.min(day + 2, monthLength)
  for (let patternDay = first; patternDay <= last; patternDay += 1) {
    if (!isBitSet(pattern.days, patternDay, CLOSEST_WEEKDAY_BIT)) continue
    const patternWeekday = shiftWeekday(weekday, patternDay - day)
    let targetDay: number
    if (patternWeekday >= 1 && patternWeekday <= 5) targetDay = patternDay
    else if (patternWeekday === 6) targetDay = patternDay > 1 ? patternDay - 1 : patternDay + 2
    else targetDay = patternDay < monthLength ? patternDay + 1 : patternDay - 2
    if (targetDay === day) return true
  }
  return false
}

const dayMatch = (pattern: CronPattern, cursor: TemporalPlainDateTime) => {
  const monthLength = daysInMonth(cursor.year, cursor.month)
  const weekday = cursor.dayOfWeek % 7
  let dayMatches = isBitSet(pattern.days, cursor.day, ALL_BIT)
  let dowMatches = false

  if (
    !dayMatches &&
    featureEnabled(pattern.days, LAST_BIT) &&
    featureEnabled(pattern.days, CLOSEST_WEEKDAY_BIT) &&
    cursor.day === lastWeekdayOfMonth(monthLength, shiftWeekday(weekday, monthLength - cursor.day))
  ) {
    dayMatches = true
  } else if (
    !dayMatches &&
    featureEnabled(pattern.days, LAST_BIT) &&
    !featureEnabled(pattern.days, CLOSEST_WEEKDAY_BIT) &&
    cursor.day === monthLength
  ) {
    dayMatches = true
  }

  if (!dayMatches && closestWeekday(pattern, monthLength, cursor.day, weekday)) dayMatches = true

  const nth = nthWeekdayBit(cursor.day)
  if (nth !== undefined) dowMatches = isBitSet(pattern.daysOfWeek, weekday, nth)
  if (
    !dowMatches &&
    isBitSet(pattern.daysOfWeek, weekday, LAST_BIT) &&
    cursor.day + 7 > monthLength
  ) {
    dowMatches = true
  }
  dowMatches = dowMatches || isBitSet(pattern.daysOfWeek, weekday, ALL_BIT)

  if ((dayMatches && pattern.starDow) || (dowMatches && pattern.starDom)) return true
  if (!pattern.starDom && !pattern.starDow) {
    return pattern.domAndDow ? dayMatches && dowMatches : dayMatches || dowMatches
  }
  return false
}

const yearMatch = (pattern: CronPattern, year: number) =>
  year >= YEAR_LOWER_LIMIT && year <= YEAR_UPPER_LIMIT && isBitSet(pattern.years, year, ALL_BIT)

const matches = (pattern: CronPattern, cursor: TemporalPlainDateTime) =>
  isBitSet(pattern.seconds, cursor.second, ALL_BIT) &&
  isBitSet(pattern.minutes, cursor.minute, ALL_BIT) &&
  isBitSet(pattern.hours, cursor.hour, ALL_BIT) &&
  dayMatch(pattern, cursor) &&
  isBitSet(pattern.months, cursor.month, ALL_BIT) &&
  yearMatch(pattern, cursor.year)

const findMatchInComponent = (target: CronComponent, value: number) => {
  for (let next = value; next <= target.max; next += 1) {
    if (isBitSet(target, next, ALL_BIT)) return next
  }
  return undefined
}

const withTime = (cursor: TemporalPlainDateTime, hour: number, minute: number, second: number) =>
  plainDateTime(cursor.year, cursor.month, cursor.day, hour, minute, second)

const addSeconds = (cursor: TemporalPlainDateTime, seconds: number) => {
  try {
    return cursor.add({ seconds })
  } catch {
    throw cronError('invalid time')
  }
}

const addDays = (cursor: TemporalPlainDateTime, days: number) => {
  try {
    return cursor.add({ days })
  } catch {
    throw cronError('invalid date')
  }
}

const resetLowerComponents = (
  time: { readonly hour: number; readonly minute: number; readonly second: number },
  componentName: 'hour' | 'minute' | 'second',
) => ({
  hour: time.hour,
  minute: componentName === 'hour' ? 0 : time.minute,
  second: componentName === 'hour' || componentName === 'minute' ? 0 : time.second,
})

const setTimeComponent = (
  cursor: TemporalPlainDateTime,
  componentName: 'hour' | 'minute' | 'second',
  value: number,
) => {
  const time =
    componentName === 'second'
      ? { hour: cursor.hour, minute: cursor.minute, second: value }
      : componentName === 'minute'
        ? { hour: cursor.hour, minute: value, second: cursor.second }
        : { hour: value, minute: cursor.minute, second: cursor.second }
  const reset = resetLowerComponents(time, componentName)
  return withTime(cursor, reset.hour, reset.minute, reset.second)
}

const startOfNextMonth = (cursor: TemporalPlainDateTime) =>
  cursor.month === 12
    ? plainDateTime(cursor.year + 1, 1, 1, 0, 0, 0)
    : plainDateTime(cursor.year, cursor.month + 1, 1, 0, 0, 0)

const startOfNextYear = (cursor: TemporalPlainDateTime) =>
  plainDateTime(cursor.year + 1, 1, 1, 0, 0, 0)

const adjustTimeComponent = (
  cursor: TemporalPlainDateTime,
  componentName: 'year' | 'month' | 'day' | 'hour' | 'minute',
) => {
  if (cursor.year >= YEAR_UPPER_LIMIT) throw cronError('time search limit exceeded')
  if (componentName === 'hour' || componentName === 'minute') {
    const stepped = addSeconds(cursor, componentName === 'hour' ? 3600 : 60)
    const reset = resetLowerComponents(stepped, componentName)
    return withTime(stepped, reset.hour, reset.minute, reset.second)
  }
  if (componentName === 'day') return withTime(addDays(cursor, 1), 0, 0, 0)
  if (componentName === 'month') return startOfNextMonth(cursor)
  return startOfNextYear(cursor)
}

const findMatchingDateComponent = (
  pattern: CronPattern,
  cursor: TemporalPlainDateTime,
  componentName: 'year' | 'month' | 'day',
) => {
  let changed = false
  for (;;) {
    const matchesComponent =
      componentName === 'year'
        ? yearMatch(pattern, cursor.year)
        : componentName === 'month'
          ? isBitSet(pattern.months, cursor.month, ALL_BIT)
          : dayMatch(pattern, cursor)
    if (matchesComponent) return { cursor, changed }
    cursor = adjustTimeComponent(cursor, componentName)
    changed = true
  }
}

const findMatchingGranularComponent = (
  pattern: CronPattern,
  cursor: TemporalPlainDateTime,
  componentName: 'hour' | 'minute' | 'second',
) => {
  const target =
    componentName === 'hour'
      ? pattern.hours
      : componentName === 'minute'
        ? pattern.minutes
        : pattern.seconds
  const current =
    componentName === 'hour'
      ? cursor.hour
      : componentName === 'minute'
        ? cursor.minute
        : cursor.second
  const match = findMatchInComponent(target, current)
  if (match !== undefined) {
    return {
      cursor: match === current ? cursor : setTimeComponent(cursor, componentName, match),
      changed: false,
    }
  }
  return {
    cursor: adjustTimeComponent(
      cursor,
      componentName === 'hour' ? 'day' : componentName === 'minute' ? 'hour' : 'minute',
    ),
    changed: true,
  }
}

const countSetValues = (target: CronComponent) => {
  let count = 0
  for (let value = target.min; value <= target.max; value += 1) {
    if (isBitSet(target, value, ALL_BIT)) count += 1
  }
  return count
}

const fixedTime = (pattern: CronPattern) =>
  [pattern.seconds, pattern.minutes, pattern.hours].every(
    target => target.step === 1 && !target.fromWildcard && countSetValues(target) === 1,
  )

const cursorFromInstant = (instant: TemporalInstant, timezone: string) => {
  const zoned = instant.toZonedDateTimeISO(timezone)
  return plainDateTime(zoned.year, zoned.month, zoned.day, zoned.hour, zoned.minute, zoned.second)
}

const instantAfterSeconds = (instant: TemporalInstant, seconds: number) =>
  instantFromEpochNanoseconds(instant.epochNanoseconds + BigInt(seconds) * nanosecondsPerSecond)

const foldOf = (instant: TemporalInstant, timezone: string) => {
  const resolution = resolveCivil(cursorFromInstant(instant, timezone), timezone)
  if (resolution.type !== 'ambiguous') return undefined
  return instant.epochNanoseconds < resolution.later.epochNanoseconds ? 'earlier' : 'later'
}

const otherFoldEdge = (origin: TemporalInstant, timezone: string) => {
  const atOffset = (offset: number) => instantAfterSeconds(origin, offset)
  const isInside = (offset: number) => foldOf(atOffset(offset), timezone) === 'earlier'
  if (isInside(MAX_OVERLAP_SECONDS)) throw cronError('time search limit exceeded')
  let insideOffset = 0
  let outsideOffset = MAX_OVERLAP_SECONDS
  while (outsideOffset - insideOffset > 1) {
    const middle = insideOffset + Math.floor((outsideOffset - insideOffset) / 2)
    if (isInside(middle)) insideOffset = middle
    else outsideOffset = middle
  }
  return atOffset(outsideOffset)
}

const walk = (
  pattern: CronPattern,
  timezone: string,
  origin: TemporalInstant,
  inclusive: boolean,
  fixed: boolean,
) => {
  let cursor = cursorFromInstant(origin, timezone)
  if (!inclusive) cursor = addSeconds(cursor, 1)

  for (let iterations = 0; iterations <= MAX_SEARCH_ITERATIONS; iterations += 1) {
    let changedDate = false
    let result = findMatchingDateComponent(pattern, cursor, 'year')
    cursor = result.cursor
    changedDate = result.changed
    if (!changedDate) {
      result = findMatchingDateComponent(pattern, cursor, 'month')
      cursor = result.cursor
      changedDate = result.changed
    }
    if (!changedDate) {
      result = findMatchingDateComponent(pattern, cursor, 'day')
      cursor = result.cursor
      changedDate = result.changed
    }
    if (changedDate) cursor = withTime(cursor, 0, 0, 0)

    let adjustedTime = false
    let granular = findMatchingGranularComponent(pattern, cursor, 'hour')
    cursor = granular.cursor
    adjustedTime = granular.changed
    if (!adjustedTime) {
      granular = findMatchingGranularComponent(pattern, cursor, 'minute')
      cursor = granular.cursor
      adjustedTime = granular.changed
    }
    if (!adjustedTime) {
      granular = findMatchingGranularComponent(pattern, cursor, 'second')
      cursor = granular.cursor
    }

    const resolution = resolveCivil(cursor, timezone)
    if (resolution.type === 'single') {
      if (matches(pattern, cursor)) return { instant: resolution.instant }
      cursor = addSeconds(cursor, 1)
      continue
    }

    if (resolution.type === 'ambiguous') {
      if (matches(pattern, cursor)) {
        const behind = (instant: TemporalInstant) =>
          !(origin.epochNanoseconds < instant.epochNanoseconds + nanosecondsPerSecond)
        if (fixed) {
          if (!behind(resolution.earlier)) return { instant: resolution.earlier }
        } else {
          if (!behind(resolution.earlier)) return { instant: resolution.earlier }
          if (!behind(resolution.later)) return { instant: resolution.later }
        }
      }
      cursor = addSeconds(cursor, 1)
      continue
    }

    if (fixed && matches(pattern, cursor)) {
      let afterGap = cursor
      let resolvedAfterGap: TemporalInstant | undefined
      for (let count = 0; count <= MAX_GAP_SEARCH_SECONDS; count += 1) {
        afterGap = addSeconds(afterGap, 1)
        const resolved = resolveCivil(afterGap, timezone)
        if (resolved.type === 'single') {
          resolvedAfterGap = resolved.instant
          break
        }
        if (resolved.type === 'ambiguous') {
          resolvedAfterGap = resolved.earlier
          break
        }
      }
      if (resolvedAfterGap === undefined) throw cronError('time search limit exceeded')
      const afterGapMatchesDate =
        dayMatch(pattern, afterGap) &&
        isBitSet(pattern.months, afterGap.month, ALL_BIT) &&
        yearMatch(pattern, afterGap.year)
      const comparison = resolvedAfterGap.epochNanoseconds - origin.epochNanoseconds
      const matchesDirection = comparison > 0n || (comparison === 0n && inclusive)
      if (afterGapMatchesDate && matchesDirection) return { instant: resolvedAfterGap }
      cursor = afterGap
    } else {
      cursor = addSeconds(cursor, 1)
    }
  }
  throw cronError('time search limit exceeded')
}

export const nextCron = (cron: string, timezone: string, after: TemporalInstant) => {
  validateTimezone(timezone)
  const pattern = parseCron(cron)
  const fixed = fixedTime(pattern)
  const inFold = walk(pattern, timezone, after, false, fixed).instant
  if (fixed) return inFold
  if (foldOf(after, timezone) !== 'earlier') return inFold

  const otherEdge = otherFoldEdge(after, timezone)
  if (inFold.epochNanoseconds < otherEdge.epochNanoseconds) return inFold
  const inOtherFold = walk(pattern, timezone, otherEdge, true, fixed).instant
  return inOtherFold.epochNanoseconds < inFold.epochNanoseconds ? inOtherFold : inFold
}
