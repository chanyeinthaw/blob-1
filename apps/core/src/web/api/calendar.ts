import type { RequestPayload, ScheduleState, Weekday } from '@blob-1/contracts'
import { Clock, Effect } from 'effect'

import { nextCron } from '../../calendar/cron.ts'
import {
  addSchedule as insertSchedule,
  addWatch as insertWatch,
  clearCheckin as clearStoredCheckin,
  getCheckin,
  getTimezone as getStoredTimezone,
  listSchedules,
  listWatches,
  removeSchedule as deleteSchedule,
  removeWatch as deleteWatch,
  setCheckin as storeCheckin,
  setTimezone as storeTimezone,
  type Checkin,
  type Schedule,
  type Watch,
} from '../../calendar/store.ts'
import {
  instantFromUnixSeconds,
  parseTime,
  unixSecondsCeil,
  validateTimezone,
} from '../../calendar/time.ts'
import { requireAgent, sqlite } from './data.ts'
import type { HandlerDeps } from './typesInternal.ts'

const nowSeconds = Clock.currentTimeMillis.pipe(Effect.map(ms => Math.floor(ms / 1000)))
const serviceError = (error: { readonly message: string }) => error.message

const tryCalendar = <A>(run: () => A) =>
  Effect.try({
    try: run,
    catch: cause => (cause instanceof Error ? cause.message : String(cause)),
  })

const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
const OCCURRENCE_PAGE_LIMIT = 500

const token = (value: string, prefix: 's' | 'w') => {
  if (!value.startsWith(prefix)) throw new Error(`expected ${prefix} id`)
  const number = value.slice(prefix.length)
  if (number === '' || !/^\d+$/.test(number)) throw new Error(`invalid ${prefix} id`)
  const parsed = Number(number)
  if (!Number.isSafeInteger(parsed)) throw new Error(`invalid ${prefix} id`)
  return parsed
}

const describeTarget = Effect.fn('WebApi.describeTarget')(function* (
  deps: HandlerDeps,
  agentId: string,
  toDest: number | null,
  reply: string | null,
) {
  if (toDest !== null) {
    const destination = yield* deps.messengers
      .place(agentId, toDest)
      .pipe(Effect.mapError(serviceError))
    if (destination === undefined) return `d${toDest}`
    if (destination.place.dm) return 'Direct message'
    if (destination.place.thread !== null) return `Thread ${destination.place.thread}`
    return `Channel ${destination.place.channel}`
  }
  return reply === null ? null : `Reply ${reply}`
})

const scheduleItem = Effect.fn('WebApi.scheduleItem')(function* (
  deps: HandlerDeps,
  agentId: string,
  schedule: Schedule,
) {
  return {
    id: `s${schedule.id}`,
    text: schedule.text,
    kind: schedule.at === null ? ('cron' as const) : ('at' as const),
    when: schedule.at ?? schedule.cron ?? '',
    timezone: schedule.timezone,
    nextDue: schedule.nextDue,
    target: yield* describeTarget(deps, agentId, schedule.toDest, schedule.reply),
  }
})

const watchItem = Effect.fn('WebApi.watchItem')(function* (
  deps: HandlerDeps,
  agentId: string,
  watch: Watch,
) {
  return {
    id: `w${watch.id}`,
    text: watch.text,
    until: watch.until,
    target: yield* describeTarget(deps, agentId, watch.toDest, watch.reply),
  }
})

const checkinConfig = (checkin: Checkin | null) =>
  checkin === null
    ? null
    : {
        every: checkin.every,
        days: checkin.days
          .split(',')
          .filter((day): day is Weekday => (WEEKDAYS as ReadonlyArray<string>).includes(day)),
        startHour: checkin.startHour,
        endHour: checkin.endHour,
        discordInbox: checkin.discordInbox,
      }

export const scheduleReply = Effect.fn('WebApi.scheduleReply')(function* (
  deps: HandlerDeps,
  agentId: string,
) {
  const timezone = yield* getStoredTimezone(deps.sql, agentId).pipe(Effect.mapError(serviceError))
  const schedules = yield* listSchedules(deps.sql, agentId).pipe(Effect.mapError(serviceError))
  const watches = yield* listWatches(deps.sql, agentId).pipe(Effect.mapError(serviceError))
  const checkin = yield* getCheckin(deps.sql, agentId).pipe(Effect.mapError(serviceError))
  const nextCheckinValue = yield* deps.calendar
    .nextCheckinTimestamp(agentId)
    .pipe(Effect.mapError(serviceError))
  return {
    timezone,
    schedules: yield* Effect.forEach(schedules, schedule => scheduleItem(deps, agentId, schedule)),
    checkin: checkinConfig(checkin),
    nextCheckin: nextCheckinValue ?? null,
    watches: yield* Effect.forEach(watches, watch => watchItem(deps, agentId, watch)),
  } satisfies ScheduleState
})

export const getSchedule = (deps: HandlerDeps) =>
  Effect.fn('WebApi.getSchedule')(function* (payload: RequestPayload<'schedule.get'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    return yield* scheduleReply(deps, payload.agentId)
  })

export const getOccurrences = (deps: HandlerDeps) =>
  Effect.fn('WebApi.getOccurrences')(function* (payload: RequestPayload<'schedule.occurrences'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    if (payload.end < payload.start || payload.end - payload.start > 90 * 86_400) {
      return yield* Effect.fail('Range must be at most 90 days')
    }
    const cursor = payload.cursor ?? null
    const effectiveStart = cursor === null ? payload.start : Math.max(payload.start, cursor.at)
    const schedules = yield* listSchedules(deps.sql, payload.agentId).pipe(
      Effect.mapError(serviceError),
    )
    const all: Array<{ readonly at: number; readonly id: string }> = []
    for (const schedule of schedules) {
      const id = `s${schedule.id}`
      let count = 0
      for (const at of deps.calendar.occurrences(
        schedule,
        effectiveStart,
        payload.end,
        OCCURRENCE_PAGE_LIMIT + 2,
      )) {
        if (cursor !== null && (at < cursor.at || (at === cursor.at && id <= cursor.scheduleId))) {
          continue
        }
        all.push({ at, id })
        count += 1
        if (count > OCCURRENCE_PAGE_LIMIT) break
      }
    }
    all.sort(
      (left, right) => left.at - right.at || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
    )
    const hasMore = all.length > OCCURRENCE_PAGE_LIMIT
    const page = all.slice(0, OCCURRENCE_PAGE_LIMIT)
    const last = page[page.length - 1]
    return {
      occurrences: page.map(entry => ({ scheduleId: entry.id, at: entry.at })),
      nextCursor: hasMore && last !== undefined ? { at: last.at, scheduleId: last.id } : null,
    }
  })

export const setTimezone = (deps: HandlerDeps) =>
  Effect.fn('WebApi.setTimezone')(function* (payload: RequestPayload<'schedule.setTimezone'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    const timezone = yield* tryCalendar(() => validateTimezone(payload.timezone.trim())).pipe(
      Effect.mapError(() => 'Invalid timezone'),
    )
    yield* storeTimezone(deps.sql, payload.agentId, timezone).pipe(Effect.mapError(serviceError))
    return yield* scheduleReply(deps, payload.agentId)
  })

export const addSchedule = (deps: HandlerDeps) =>
  Effect.fn('WebApi.addSchedule')(function* (payload: RequestPayload<'schedule.add'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    const text = payload.text.trim()
    if (text === '') return yield* Effect.fail('Task is required')
    const configured =
      payload.timezone === null || payload.timezone.trim() === ''
        ? yield* getStoredTimezone(deps.sql, payload.agentId).pipe(Effect.mapError(serviceError))
        : payload.timezone.trim()
    const timezone = yield* tryCalendar(() => validateTimezone(configured))
    const when = payload.when.trim()
    const now = yield* nowSeconds
    const dueNanoseconds = yield* tryCalendar(() => {
      if (payload.kind === 'at') {
        const instant = parseTime(when, timezone)
        if (instant.epochNanoseconds <= BigInt(now) * 1_000_000_000n) {
          throw new Error('at must be in the future')
        }
        return instant.epochNanoseconds
      }
      return nextCron(when, timezone, instantFromUnixSeconds(now)).epochNanoseconds
    })
    yield* insertSchedule(deps.sql, payload.agentId, {
      text,
      at: payload.kind === 'at' ? when : null,
      cron: payload.kind === 'cron' ? when : null,
      timezone,
      toDest: null,
      reply: null,
      nextDue: Number(unixSecondsCeil(dueNanoseconds)),
    }).pipe(Effect.mapError(serviceError))
    return yield* scheduleReply(deps, payload.agentId)
  })

export const removeSchedule = (deps: HandlerDeps) =>
  Effect.fn('WebApi.removeSchedule')(function* (payload: RequestPayload<'schedule.remove'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    const id = yield* tryCalendar(() => token(payload.id, 's'))
    const removed = yield* deleteSchedule(deps.sql, payload.agentId, id).pipe(
      Effect.mapError(serviceError),
    )
    if (!removed) return yield* Effect.fail('schedule not found')
    return yield* scheduleReply(deps, payload.agentId)
  })

export const setCheckin = (deps: HandlerDeps) =>
  Effect.fn('WebApi.setCheckin')(function* (payload: RequestPayload<'checkin.set'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    if (!Number.isSafeInteger(payload.every) || payload.every < 300) {
      return yield* Effect.fail('Interval must be at least 5 minutes')
    }
    const selected = new Set<string>()
    for (const day of payload.days) {
      if (!(WEEKDAYS as ReadonlyArray<string>).includes(day) || selected.has(day)) {
        return yield* Effect.fail('Invalid days')
      }
      selected.add(day)
    }
    if (selected.size === 0) return yield* Effect.fail('Choose at least one day')
    if (
      !Number.isSafeInteger(payload.startHour) ||
      !Number.isSafeInteger(payload.endHour) ||
      payload.startHour < 0 ||
      payload.startHour >= payload.endHour ||
      payload.endHour > 24
    ) {
      return yield* Effect.fail('End hour must be after start hour')
    }
    yield* storeCheckin(deps.sql, payload.agentId, {
      every: payload.every,
      days: WEEKDAYS.filter(day => selected.has(day)).join(','),
      startHour: payload.startHour,
      endHour: payload.endHour,
      discordInbox: payload.discordInbox,
    }).pipe(Effect.mapError(serviceError))
    return yield* scheduleReply(deps, payload.agentId)
  })

export const clearCheckin = (deps: HandlerDeps) =>
  Effect.fn('WebApi.clearCheckin')(function* (payload: RequestPayload<'checkin.clear'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    yield* clearStoredCheckin(deps.sql, payload.agentId).pipe(Effect.mapError(serviceError))
    return yield* scheduleReply(deps, payload.agentId)
  })

export const addWatch = (deps: HandlerDeps) =>
  Effect.fn('WebApi.addWatch')(function* (payload: RequestPayload<'watch.add'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    const text = payload.text.trim()
    if (text === '') return yield* Effect.fail('watch text must not be blank')
    if ([...text].length > 1000) {
      return yield* Effect.fail('watch text must not exceed 1000 characters')
    }
    const now = yield* nowSeconds
    const watches = yield* listWatches(deps.sql, payload.agentId).pipe(
      Effect.mapError(serviceError),
    )
    const active = watches.filter(watch => watch.until === null || watch.until > now)
    if (active.length >= 20) return yield* Effect.fail('at most 20 active watches are allowed')
    const timezone = yield* getStoredTimezone(deps.sql, payload.agentId).pipe(
      Effect.mapError(serviceError),
    )
    const untilText = payload.until?.trim() ?? ''
    const until =
      untilText === ''
        ? null
        : yield* tryCalendar(() => {
            const instant = parseTime(untilText, validateTimezone(timezone))
            if (instant.epochNanoseconds <= BigInt(now) * 1_000_000_000n) {
              throw new Error('until must be in the future')
            }
            return Number(unixSecondsCeil(instant.epochNanoseconds))
          })
    yield* insertWatch(deps.sql, payload.agentId, {
      text,
      toDest: null,
      reply: null,
      until,
    }).pipe(Effect.mapError(serviceError))
    return yield* scheduleReply(deps, payload.agentId)
  })

export const removeWatch = (deps: HandlerDeps) =>
  Effect.fn('WebApi.removeWatch')(function* (payload: RequestPayload<'watch.remove'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    const id = yield* tryCalendar(() => token(payload.id, 'w'))
    const removed = yield* deleteWatch(deps.sql, payload.agentId, id).pipe(
      Effect.mapError(serviceError),
    )
    if (!removed) return yield* Effect.fail('watch not found')
    return yield* scheduleReply(deps, payload.agentId)
  })

export const calendarHandlers = (deps: HandlerDeps) => ({
  'schedule.get': getSchedule(deps),
  'schedule.occurrences': getOccurrences(deps),
  'schedule.setTimezone': setTimezone(deps),
  'schedule.add': addSchedule(deps),
  'schedule.remove': removeSchedule(deps),
  'checkin.set': setCheckin(deps),
  'checkin.clear': clearCheckin(deps),
  'watch.add': addWatch(deps),
  'watch.remove': removeWatch(deps),
})
