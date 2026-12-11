/* oxlint-disable anti-slop/no-runtime-typeof -- check-in intervals mirror Rust's untagged string-or-integer argument. */
import { Clock, Context, Deferred, Effect, Layer, Ref, Result, Schema, Scope } from 'effect'
import { SqlClient } from 'effect/sql'

import { AgentInbox } from '../loops/AgentInbox.ts'
import { MemoryStore } from '../memory/store.ts'
import { Messengers } from '../messengers/Messengers.ts'
import type { Tool } from '../toolkit/Tool.ts'
import { ToolError } from '../toolkit/Tool.ts'
import { nextCheckin, nextCheckinTimestamp } from './checkinSchedule.ts'
import { nextCron } from './cron.ts'
import { occurrences } from './occurrences.ts'
import { checkinToolSpec, scheduleToolSpecs, settingsToolSpec, watchToolSpecs } from './specs.ts'
import {
  addSchedule as insertSchedule,
  addWatch as insertWatch,
  claimSchedule,
  clearCheckin as clearStoredCheckin,
  dueSchedules,
  getCheckin,
  getTimezone as getStoredTimezone,
  listSchedules as listStoredSchedules,
  listWatches as listStoredWatches,
  removeSchedule as deleteSchedule,
  removeWatch as deleteWatch,
  setCheckin as storeCheckin,
  setTimezone as storeTimezone,
  type Checkin,
  type Schedule,
  type Watch,
} from './store.ts'
import type { TemporalInstant } from './temporal.ts'
import {
  formatMinute,
  instantFromEpochNanoseconds,
  instantFromUnixSeconds,
  nanosecondsPerSecond,
  parseTime,
  unixSecondsCeil,
  unixSecondsFloor,
  validateTimezone,
} from './time.ts'

class CalendarError extends Schema.TaggedError<CalendarError, { readonly brand: unique symbol }>()(
  'CalendarError',
  {
    message: Schema.String,
  },
) {}

interface AddScheduleInput {
  readonly text: string
  readonly at?: string | null
  readonly cron?: string | null
  readonly tz?: string | null
  readonly to?: string | null
  readonly reply?: string | null
}

interface AddWatchInput {
  readonly text: string
  readonly to?: string | null
  readonly reply?: string | null
  readonly until?: string | null
}

export interface CalendarConfig {
  readonly agentIds: ReadonlyArray<string>
}

const optionalString = Schema.optionalKey(Schema.NullOr(Schema.String))
const optionalBoolean = Schema.optionalKey(Schema.NullOr(Schema.Boolean))

const AddScheduleArguments = Schema.Struct({
  text: Schema.String,
  at: optionalString,
  cron: optionalString,
  tz: optionalString,
  to: optionalString,
  reply: optionalString,
})

const AddWatchArguments = Schema.Struct({
  text: Schema.String,
  to: optionalString,
  reply: optionalString,
  until: optionalString,
})

const IdArguments = Schema.Struct({
  id: Schema.String,
})

const CheckinArguments = Schema.Struct({
  action: Schema.Literals(['show', 'set', 'off']),
  every: Schema.optionalKey(Schema.NullOr(Schema.Union([Schema.String, Schema.Int]))),
  days: optionalString,
  hours: optionalString,
  discord_inbox: optionalBoolean,
})

const SettingsArguments = Schema.Struct({
  action: Schema.Literals(['show', 'set_timezone']),
  timezone: optionalString,
})

const decodeScheduleArguments = Schema.decodeUnknownEffect(
  Schema.fromJsonString(AddScheduleArguments),
)
const decodeWatchArguments = Schema.decodeUnknownEffect(Schema.fromJsonString(AddWatchArguments))
const decodeIdArguments = Schema.decodeUnknownEffect(Schema.fromJsonString(IdArguments))
const decodeCheckinArguments = Schema.decodeUnknownEffect(Schema.fromJsonString(CheckinArguments))
const decodeSettingsArguments = Schema.decodeUnknownEffect(Schema.fromJsonString(SettingsArguments))
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

const calendarError = (cause: unknown) =>
  new CalendarError({ message: cause instanceof Error ? cause.message : String(cause) })

const tryCalendar = <A>(run: () => A) => Effect.try({ try: run, catch: calendarError })

const schemaError = (error: Schema.SchemaError) => new CalendarError({ message: error.message })

const serviceError = (cause: { readonly message: string }) =>
  new CalendarError({ message: cause.message })

const currentInstant = Clock.currentTimeNanos.pipe(Effect.map(instantFromEpochNanoseconds))

const storeEffect = <A, E extends { readonly message: string }, R>(
  effect: Effect.Effect<A, E, R>,
) => effect.pipe(Effect.mapError(serviceError))

const token = (value: string, prefix: string) => {
  if (!value.startsWith(prefix)) throw new Error(`expected ${prefix} id`)
  const number = value.slice(prefix.length)
  if (number === '' || !/^\d+$/.test(number)) throw new Error(`invalid ${prefix} id`)
  const parsed = Number(number)
  if (!Number.isSafeInteger(parsed)) throw new Error(`invalid ${prefix} id`)
  return parsed
}

const escapeDefault = (text: string) => {
  let escaped = ''
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0
    if (character === '\t') escaped += '\\t'
    else if (character === '\r') escaped += '\\r'
    else if (character === '\n') escaped += '\\n'
    else if (character === "'") escaped += "\\'"
    else if (character === '"') escaped += '\\"'
    else if (character === '\\') escaped += '\\\\'
    else if (code >= 0x20 && code <= 0x7e) escaped += character
    else escaped += `\\u{${code.toString(16)}}`
  }
  return escaped
}

const xmlEscape = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

const xmlAttribute = (value: string) => xmlEscape(value).replaceAll('"', '&quot;')

const forAttribute = (value: string | null) =>
  value === null ? '' : ` for="${xmlAttribute(value)}"`

const renderCheckinBody = (watches: ReadonlyArray<Watch>, local: (until: number) => string) =>
  watches
    .map(
      watch =>
        `<watch id="w${watch.id}"${
          watch.until === null ? '' : ` until="${xmlAttribute(local(watch.until))}"`
        }${watch.toDest === null ? '' : ` to="d${watch.toDest}"`}${forAttribute(watch.reply)}>\n${xmlEscape(
          watch.text,
        )}\n</watch>`,
    )
    .join('\n')

const formatCheckin = (checkin: Checkin) =>
  `every: ${checkin.every}s\ndays: ${checkin.days}\nhours: ${String(checkin.startHour).padStart(2, '0')}-${String(
    checkin.endHour,
  ).padStart(2, '0')}\ndiscord_inbox: ${checkin.discordInbox}`

const parseEvery = (every: string | number) => {
  let seconds: number
  if (typeof every === 'number') {
    seconds = every
  } else {
    const text = every.trim()
    const unit = (
      [
        ['m', 60],
        ['h', 3600],
        ['d', 86400],
      ] as const
    ).find(([suffix]) => text.endsWith(suffix))
    if (unit === undefined) throw new Error('invalid interval')
    const number = text.slice(0, -unit[0].length)
    if (!/^[+-]?\d+$/.test(number)) throw new Error('invalid interval')
    seconds = Number(number) * unit[1]
    if (!Number.isSafeInteger(seconds)) throw new Error('invalid interval')
  }
  if (seconds < 300) throw new Error('interval must be at least 5 minutes')
  return seconds
}

const dayOrder = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const

const parseDays = (days: string) => {
  const normalized = days.trim().toLowerCase()
  if (normalized === 'daily') return dayOrder.join(',')
  if (normalized === 'weekdays') return 'mon,tue,wed,thu,fri'
  const selected: Array<string> = []
  for (const day of normalized.split(',').map(part => part.trim())) {
    if (!new Set<string>(dayOrder).has(day) || selected.includes(day)) {
      throw new Error('invalid days')
    }
    selected.push(day)
  }
  if (selected.length === 0) throw new Error('invalid days')
  return dayOrder.filter(day => selected.includes(day)).join(',')
}

const parseHours = (hours: string) => {
  const parts = hours.trim().split('-')
  if (parts.length !== 2) throw new Error('invalid hours')
  const [start, end] = parts
  if (start?.length !== 2 || end?.length !== 2 || !/^\d{2}$/.test(start) || !/^\d{2}$/.test(end)) {
    throw new Error('invalid hours')
  }
  const startHour = Number(start)
  const endHour = Number(end)
  if (startHour >= endHour || endHour > 24) throw new Error('invalid hours')
  return { startHour, endHour }
}

const withHours = (checkin: Checkin, hours: string | undefined) => {
  if (hours === undefined) return checkin
  return { ...checkin, ...parseHours(hours) }
}

const required = (value: string | null | undefined, field: string) => {
  const cleaned = value?.trim()
  if (cleaned === undefined || cleaned === '') throw new Error(`${field} is required`)
  return cleaned
}

const present = <A>(value: A | null | undefined): value is A =>
  value !== null && value !== undefined

const renderLocalUntil = (until: number, timezone: string) => {
  try {
    return `${formatMinute(instantFromUnixSeconds(until), timezone)} ${timezone}`
  } catch {
    return String(until)
  }
}

const formatLate = (lateNanoseconds: bigint) => {
  const minutes = Number(lateNanoseconds / (60n * nanosecondsPerSecond))
  if (minutes >= 60) {
    return minutes % 60 === 0
      ? `${Math.floor(minutes / 60)}h`
      : `${Math.floor(minutes / 60)}h${minutes % 60}m`
  }
  return `${minutes}m`
}

const makeTool = (
  spec: Tool['spec'],
  execute: (
    agentId: string,
    name: string,
    argumentsJson: string,
  ) => Effect.Effect<string, CalendarError>,
) => {
  const tool: Tool = {
    spec,
    scopes: ['chat'],
    run: (args, context) =>
      execute(context.agentId, spec.name, args).pipe(
        Effect.mapError(error => new ToolError({ message: error.message })),
        Effect.map(content => ({ content })),
      ),
  }
  return tool
}

const makeSingleTool = (
  spec: Tool['spec'],
  execute: (agentId: string, argumentsJson: string) => Effect.Effect<string, CalendarError>,
) => {
  const tool: Tool = {
    spec,
    scopes: ['chat'],
    run: (args, context) =>
      execute(context.agentId, args).pipe(
        Effect.mapError(error => new ToolError({ message: error.message })),
        Effect.map(content => ({ content })),
      ),
  }
  return tool
}

interface AgentSchedulerState {
  activeSignature: string | null | undefined
  nextCheckinAt: bigint | null
  lastSlot: bigint | null
}

const newAgentSchedulerState = () => {
  const state: AgentSchedulerState = {
    activeSignature: undefined,
    nextCheckinAt: null,
    lastSlot: null,
  }
  return state
}

const checkinSignature = (checkin: Checkin | null, timezone: string) =>
  checkin === null
    ? null
    : JSON.stringify([
        checkin.every,
        checkin.days,
        checkin.startHour,
        checkin.endHour,
        checkin.discordInbox,
        timezone,
      ])

export interface CalendarService {
  readonly addSchedule: (
    agentId: string,
    input: AddScheduleInput,
  ) => Effect.Effect<string, CalendarError>
  readonly listSchedules: (agentId: string) => Effect.Effect<string, CalendarError>
  readonly removeSchedule: (agentId: string, id: string) => Effect.Effect<string, CalendarError>
  readonly executeSchedule: (
    agentId: string,
    name: string,
    argumentsJson: string,
  ) => Effect.Effect<string, CalendarError>
  readonly addWatch: (agentId: string, input: AddWatchInput) => Effect.Effect<string, CalendarError>
  readonly listWatches: (agentId: string) => Effect.Effect<string, CalendarError>
  readonly removeWatch: (agentId: string, id: string) => Effect.Effect<string, CalendarError>
  readonly executeWatch: (
    agentId: string,
    name: string,
    argumentsJson: string,
  ) => Effect.Effect<string, CalendarError>
  readonly executeCheckin: (
    agentId: string,
    argumentsJson: string,
  ) => Effect.Effect<string, CalendarError>
  readonly executeSettings: (
    agentId: string,
    argumentsJson: string,
  ) => Effect.Effect<string, CalendarError>
  readonly getTimezone: (agentId: string) => Effect.Effect<string, CalendarError>
  readonly setTimezone: (agentId: string, timezone: string) => Effect.Effect<string, CalendarError>
  readonly nextCheckinTimestamp: (
    agentId: string,
  ) => Effect.Effect<number | undefined, CalendarError>
  readonly occurrences: (
    schedule: Schedule,
    start: number,
    end: number,
    limit: number,
  ) => ReadonlyArray<number>
  readonly addAgent: (agentId: string) => Effect.Effect<void>
  readonly removeAgent: (agentId: string) => Effect.Effect<void>
  readonly tools: ReadonlyArray<Tool>
}

export class Calendar extends Context.Service<Calendar, CalendarService>()(
  '@blob-1/core/calendar/Calendar',
) {
  static readonly layer = (config: CalendarConfig) => Layer.effect(Calendar, makeCalendar(config))
}

const makeCalendar = Effect.fn('Calendar.make')(function* (config: CalendarConfig) {
  const sql = yield* SqlClient.SqlClient
  const inbox = yield* AgentInbox
  const messengers = yield* Messengers
  const scope = yield* Scope.Scope

  const targetDestination = Effect.fn('Calendar.targetDestination')(function* (
    agentId: string,
    to: string | undefined,
    reply: string | undefined,
  ) {
    if (to !== undefined && reply !== undefined) {
      return yield* new CalendarError({ message: 'specify at most one of to or reply' })
    }
    let toDest: number | null = null
    if (to !== undefined) {
      const id = yield* tryCalendar(() => token(to, 'd'))
      const destination = yield* messengers.place(agentId, id).pipe(Effect.mapError(serviceError))
      if (destination === undefined) {
        return yield* new CalendarError({ message: 'destination not found' })
      }
      toDest = id
    }
    if (reply !== undefined) {
      const id = yield* tryCalendar(() => token(reply, 'm'))
      const row = yield* Effect.gen(function* () {
        const memory = yield* MemoryStore
        return yield* memory.message(agentId, id)
      }).pipe(
        Effect.provide(MemoryStore.layer),
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError(serviceError),
      )
      if (row?.meta?.type !== 'message') {
        return yield* new CalendarError({ message: 'reply message not found' })
      }
    }
    return toDest
  })

  const homeExists = (agentId: string) =>
    messengers.hasHome(agentId).pipe(Effect.mapError(serviceError))

  const addSchedule = Effect.fn('Calendar.addSchedule')(function* (
    agentId: string,
    input: AddScheduleInput,
  ) {
    const at = present(input.at) ? input.at : undefined
    const cron = present(input.cron) ? input.cron : undefined
    const to = present(input.to) ? input.to : undefined
    const reply = present(input.reply) ? input.reply : undefined
    if ((at !== undefined) === (cron !== undefined)) {
      return yield* new CalendarError({ message: 'specify exactly one of at or cron' })
    }
    if (to !== undefined && reply !== undefined) {
      return yield* new CalendarError({ message: 'specify at most one of to or reply' })
    }

    const configuredTimezone = present(input.tz)
      ? input.tz
      : yield* storeEffect(getStoredTimezone(sql, agentId))
    const timezone = yield* tryCalendar(() => validateTimezone(configuredTimezone))
    const now = yield* currentInstant
    const due = yield* tryCalendar(() => {
      if (at !== undefined) {
        const parsed = parseTime(at, timezone)
        if (parsed.epochNanoseconds <= now.epochNanoseconds) {
          throw new Error('at must be in the future')
        }
        return parsed
      }
      if (cron === undefined) throw new Error('missing cron')
      return nextCron(cron, timezone, now)
    })
    const toDest = yield* targetDestination(agentId, to, reply)
    const nextDue = Number(unixSecondsCeil(due.epochNanoseconds))
    const id = yield* storeEffect(
      insertSchedule(sql, agentId, {
        text: input.text,
        at: at ?? null,
        cron: cron ?? null,
        timezone,
        toDest,
        reply: reply ?? null,
        nextDue,
      }),
    )
    return `scheduled s${id}, next ${formatMinute(due, timezone)} ${timezone}`
  })

  const listSchedules = Effect.fn('Calendar.listSchedules')(function* (agentId: string) {
    const schedules = yield* storeEffect(listStoredSchedules(sql, agentId))
    if (schedules.length === 0) return 'no schedules'
    return yield* tryCalendar(() =>
      schedules
        .map(schedule => {
          const timezone = validateTimezone(schedule.timezone)
          const due = instantFromUnixSeconds(schedule.nextDue)
          const when =
            schedule.at !== null
              ? `at ${schedule.at}`
              : schedule.cron !== null
                ? `cron ${schedule.cron}`
                : (() => {
                    throw new Error('invalid schedule')
                  })()
          const target =
            schedule.toDest !== null
              ? ` to d${schedule.toDest}`
              : schedule.reply !== null
                ? ` reply ${schedule.reply}`
                : ''
          return `s${schedule.id} next ${formatMinute(due, timezone)} ${timezone} ${when} tz ${schedule.timezone}${target} ${escapeDefault(
            schedule.text,
          )}`
        })
        .join('\n'),
    )
  })

  const removeSchedule = Effect.fn('Calendar.removeSchedule')(function* (
    agentId: string,
    id: string,
  ) {
    const parsed = yield* tryCalendar(() => token(id, 's'))
    const removed = yield* storeEffect(deleteSchedule(sql, agentId, parsed))
    if (!removed) return yield* new CalendarError({ message: 'schedule not found' })
    return `removed ${id}`
  })

  const executeSchedule = Effect.fn('Calendar.executeSchedule')(function* (
    agentId: string,
    name: string,
    argumentsJson: string,
  ) {
    if (name === 'schedule') {
      const input = yield* decodeScheduleArguments(argumentsJson).pipe(Effect.mapError(schemaError))
      return yield* addSchedule(agentId, input)
    }
    if (name === 'unschedule') {
      const input = yield* decodeIdArguments(argumentsJson).pipe(Effect.mapError(schemaError))
      return yield* removeSchedule(agentId, input.id)
    }
    if (name === 'schedules') {
      yield* decodeJson(argumentsJson).pipe(Effect.mapError(schemaError))
      return yield* listSchedules(agentId)
    }
    return yield* new CalendarError({ message: 'unknown schedule tool' })
  })

  const addWatch = Effect.fn('Calendar.addWatch')(function* (
    agentId: string,
    input: AddWatchInput,
  ) {
    if (input.text.trim() === '') {
      return yield* new CalendarError({ message: 'watch text must not be blank' })
    }
    if ([...xmlEscape(input.text)].length > 1000) {
      return yield* new CalendarError({ message: 'watch text must not exceed 1000 characters' })
    }
    const now = yield* currentInstant
    const nowSeconds = Number(unixSecondsFloor(now.epochNanoseconds))
    const watches = yield* storeEffect(listStoredWatches(sql, agentId))
    const active = watches.filter(watch => watch.until === null || watch.until > nowSeconds).length
    if (active >= 20) {
      return yield* new CalendarError({ message: 'at most 20 active watches are allowed' })
    }
    const to = present(input.to) ? input.to : undefined
    const reply = present(input.reply) ? input.reply : undefined
    const toDest = yield* targetDestination(agentId, to, reply)
    const storedTimezone = yield* storeEffect(getStoredTimezone(sql, agentId))
    const until = yield* tryCalendar(() => {
      if (!present(input.until)) return null
      const timezone = validateTimezone(storedTimezone)
      const time = parseTime(input.until, timezone)
      if (time.epochNanoseconds <= now.epochNanoseconds) {
        throw new Error('until must be in the future')
      }
      return Number(unixSecondsCeil(time.epochNanoseconds))
    })
    const id = yield* storeEffect(
      insertWatch(sql, agentId, {
        text: input.text,
        toDest,
        reply: reply ?? null,
        until,
      }),
    )
    return `watching w${id}`
  })

  const listWatches = Effect.fn('Calendar.listWatches')(function* (agentId: string) {
    const watches = yield* storeEffect(listStoredWatches(sql, agentId))
    if (watches.length === 0) return 'no watches'
    const storedTimezone = yield* storeEffect(getStoredTimezone(sql, agentId))
    return yield* tryCalendar(() => {
      const timezone = validateTimezone(storedTimezone)
      return watches
        .map(watch => {
          const until =
            watch.until === null
              ? ''
              : ` until ${formatMinute(instantFromUnixSeconds(watch.until), timezone)} ${timezone}`
          const target =
            watch.toDest !== null
              ? ` to d${watch.toDest}`
              : watch.reply !== null
                ? ` reply ${watch.reply}`
                : ''
          return `w${watch.id}${until}${target} ${escapeDefault(watch.text)}`
        })
        .join('\n')
    })
  })

  const removeWatch = Effect.fn('Calendar.removeWatch')(function* (agentId: string, id: string) {
    const parsed = yield* tryCalendar(() => token(id, 'w'))
    const removed = yield* storeEffect(deleteWatch(sql, agentId, parsed))
    if (!removed) return yield* new CalendarError({ message: 'watch not found' })
    return `removed ${id}`
  })

  const executeWatch = Effect.fn('Calendar.executeWatch')(function* (
    agentId: string,
    name: string,
    argumentsJson: string,
  ) {
    if (name === 'watch') {
      const input = yield* decodeWatchArguments(argumentsJson).pipe(Effect.mapError(schemaError))
      return yield* addWatch(agentId, input)
    }
    if (name === 'unwatch') {
      const input = yield* decodeIdArguments(argumentsJson).pipe(Effect.mapError(schemaError))
      return yield* removeWatch(agentId, input.id)
    }
    if (name === 'watches') {
      yield* decodeJson(argumentsJson).pipe(Effect.mapError(schemaError))
      return yield* listWatches(agentId)
    }
    return yield* new CalendarError({ message: 'unknown watch tool' })
  })

  const executeCheckin = Effect.fn('Calendar.executeCheckin')(function* (
    agentId: string,
    argumentsJson: string,
  ) {
    const args = yield* decodeCheckinArguments(argumentsJson).pipe(Effect.mapError(schemaError))
    if (args.action === 'show') {
      const checkin = yield* storeEffect(getCheckin(sql, agentId))
      return checkin === null ? 'off' : formatCheckin(checkin)
    }
    if (args.action === 'off') {
      yield* storeEffect(clearStoredCheckin(sql, agentId))
      return 'check-in off'
    }

    const current = yield* storeEffect(getCheckin(sql, agentId))
    const checkin = yield* tryCalendar(() => {
      const every = present(args.every) ? parseEvery(args.every) : undefined
      const days = present(args.days) ? parseDays(args.days) : undefined
      const hours = present(args.hours) ? args.hours : undefined
      if (current !== null) {
        return withHours(
          {
            every: every ?? current.every,
            days: days ?? current.days,
            startHour: current.startHour,
            endHour: current.endHour,
            discordInbox: present(args.discord_inbox) ? args.discord_inbox : current.discordInbox,
          },
          hours,
        )
      }
      if (every === undefined) throw new Error('every is required when creating a check-in')
      if (days === undefined) throw new Error('days is required when creating a check-in')
      if (hours === undefined) throw new Error('hours is required when creating a check-in')
      const parsedHours = parseHours(hours)
      return {
        every,
        days,
        startHour: parsedHours.startHour,
        endHour: parsedHours.endHour,
        discordInbox: present(args.discord_inbox) ? args.discord_inbox : true,
      }
    })
    yield* storeEffect(storeCheckin(sql, agentId, checkin))
    return `check-in set\n${formatCheckin(checkin)}`
  })

  const getTimezone = Effect.fn('Calendar.getTimezone')(function* (agentId: string) {
    return yield* storeEffect(getStoredTimezone(sql, agentId))
  })

  const setTimezone = Effect.fn('Calendar.setTimezone')(function* (agentId: string, value: string) {
    const timezone = yield* tryCalendar(() => validateTimezone(required(value, 'timezone')))
    yield* storeEffect(storeTimezone(sql, agentId, timezone))
    return `timezone: ${timezone}`
  })

  const executeSettings = Effect.fn('Calendar.executeSettings')(function* (
    agentId: string,
    argumentsJson: string,
  ) {
    const args = yield* decodeSettingsArguments(argumentsJson).pipe(Effect.mapError(schemaError))
    if (args.action === 'show') {
      const timezone = yield* getTimezone(agentId)
      return `timezone: ${timezone}`
    }
    const timezone = yield* tryCalendar(() => required(args.timezone, 'timezone'))
    return yield* setTimezone(agentId, timezone)
  })

  const schedulerStates = new Map<string, AgentSchedulerState>()
  const agentState = yield* Ref.make({
    ids: new Set(config.agentIds),
    signal: Deferred.makeUnsafe<void>(),
  })

  const wakeScheduler = Effect.gen(function* () {
    const current = yield* Ref.get(agentState)
    yield* Deferred.succeed(current.signal, undefined)
  })

  const addAgent = Effect.fnUntraced(function* (agentId: string) {
    yield* Ref.update(agentState, current => ({
      ids: new Set(current.ids).add(agentId),
      signal: current.signal,
    }))
    yield* wakeScheduler
  })

  const removeAgent = Effect.fnUntraced(function* (agentId: string) {
    schedulerStates.delete(agentId)
    yield* Ref.update(agentState, current => {
      const ids = new Set(current.ids)
      ids.delete(agentId)
      return { ids, signal: current.signal }
    })
    yield* wakeScheduler
  })

  const stateFor = (agentId: string) => {
    const existing = schedulerStates.get(agentId)
    if (existing !== undefined) return existing
    const created = newAgentSchedulerState()
    schedulerStates.set(agentId, created)
    return created
  }

  const processCheckin = Effect.fn('Calendar.processCheckin')(function* (
    agentId: string,
    state: AgentSchedulerState,
    timezone: string,
    checkin: Checkin | null,
    now: TemporalInstant,
  ) {
    const signature = checkinSignature(checkin, timezone)
    if (state.activeSignature !== signature) {
      let afterNanoseconds = now.epochNanoseconds - 120n * nanosecondsPerSecond - 1n
      if (state.lastSlot !== null && state.lastSlot > afterNanoseconds) {
        afterNanoseconds = state.lastSlot
      }
      state.nextCheckinAt = yield* tryCalendar(
        () =>
          (checkin === null
            ? undefined
            : nextCheckin(checkin, timezone, instantFromEpochNanoseconds(afterNanoseconds))
          )?.epochNanoseconds ?? null,
      )
      state.activeSignature = signature
    }

    const due = state.nextCheckinAt
    if (due === null || now.epochNanoseconds < due) return
    state.lastSlot = due
    if (now.epochNanoseconds - due <= 120n * nanosecondsPerSecond) {
      const watches = yield* storeEffect(listStoredWatches(sql, agentId))
      const nowSeconds = Number(unixSecondsFloor(now.epochNanoseconds))
      for (const watch of watches) {
        if (watch.until !== null && watch.until <= nowSeconds) {
          yield* storeEffect(deleteWatch(sql, agentId, watch.id))
        }
      }
      const active = watches.filter(watch => watch.until === null || watch.until > nowSeconds)
      if (active.length > 0) {
        const time = `${formatMinute(now, timezone)} ${timezone}`
        const text = renderCheckinBody(active, until => renderLocalUntil(until, timezone))
        const home = active.some(watch => watch.toDest === null && watch.reply === null)
          ? yield* homeExists(agentId)
          : false
        yield* inbox.deliver(agentId, {
          origin: 'schedule',
          meta: { type: 'checkin', time, home },
          text,
        })
      }
    }
    state.nextCheckinAt = yield* tryCalendar(
      () =>
        (checkin === null ? undefined : nextCheckin(checkin, timezone, now))?.epochNanoseconds ??
        null,
    )
  })

  const processDueSchedules = Effect.fn('Calendar.processDueSchedules')(function* (
    agentId: string,
  ) {
    const startedAt = yield* currentInstant
    const nowSeconds = Number(unixSecondsFloor(startedAt.epochNanoseconds))
    const jobs = yield* storeEffect(dueSchedules(sql, agentId, nowSeconds))
    for (const job of jobs) {
      yield* tryCalendar(() => validateTimezone(job.timezone))
      const now = yield* currentInstant
      const prepared = yield* tryCalendar(() => {
        const dueNanoseconds = BigInt(job.nextDue) * nanosecondsPerSecond
        const next =
          job.cron === null
            ? null
            : Number(unixSecondsFloor(nextCron(job.cron, job.timezone, now).epochNanoseconds))
        const lateNanoseconds = now.epochNanoseconds - dueNanoseconds
        const late =
          lateNanoseconds > 60n * nanosecondsPerSecond ? formatLate(lateNanoseconds) : null
        return {
          next,
          late,
          due: formatMinute(instantFromUnixSeconds(job.nextDue), job.timezone),
        }
      })
      const home = job.toDest === null && job.reply === null ? yield* homeExists(agentId) : false
      const claimed = yield* storeEffect(
        claimSchedule(sql, agentId, job.id, job.nextDue, prepared.next),
      )
      if (!claimed) continue
      yield* inbox.deliver(agentId, {
        origin: 'schedule',
        meta: {
          type: 'scheduled',
          id: `s${job.id}`,
          due: prepared.due,
          late: prepared.late,
          timezone: job.timezone,
          to: job.toDest,
          for_message: job.reply,
          home,
        },
        text: job.text,
      })
    }
  })

  const processAgent = Effect.fn('Calendar.processAgent')(function* (agentId: string) {
    const now = yield* currentInstant
    const state = stateFor(agentId)
    const checkin = yield* storeEffect(getCheckin(sql, agentId))
    const storedTimezone = yield* storeEffect(getStoredTimezone(sql, agentId))
    const timezone = yield* tryCalendar(() => validateTimezone(storedTimezone))
    yield* processCheckin(agentId, state, timezone, checkin, now)
    yield* processDueSchedules(agentId)
  })

  const computeWait = Effect.fn('Calendar.computeWait')(function* (agentIds: ReadonlySet<string>) {
    let waitNanoseconds = 60n * nanosecondsPerSecond
    const instant = yield* currentInstant
    const now = instant.epochNanoseconds
    for (const agentId of agentIds) {
      const first = (yield* storeEffect(listStoredSchedules(sql, agentId)))[0]
      if (first !== undefined) {
        const delay = BigInt(first.nextDue) * nanosecondsPerSecond - now
        const clamped = delay < 0n ? 0n : delay
        if (clamped < waitNanoseconds) waitNanoseconds = clamped
      }
      const checkinDue = schedulerStates.get(agentId)?.nextCheckinAt ?? null
      if (checkinDue !== null) {
        const delay = checkinDue - now
        const clamped = delay < 0n ? 0n : delay
        if (clamped < waitNanoseconds) waitNanoseconds = clamped
      }
    }
    return Number((waitNanoseconds + 999_999n) / 1_000_000n)
  })

  const scheduler = Effect.gen(function* () {
    for (;;) {
      const signal = yield* Ref.modify(agentState, current => {
        const fresh = Deferred.makeUnsafe<void>()
        return [fresh, { ids: current.ids, signal: fresh }] as const
      })
      const agentIds = (yield* Ref.get(agentState)).ids
      for (const agentId of agentIds) {
        const result = yield* processAgent(agentId).pipe(Effect.result)
        if (Result.isFailure(result)) {
          yield* Effect.logError(result.failure.message)
        }
      }
      const wait = yield* computeWait(agentIds).pipe(Effect.result)
      const waitMs = Result.isSuccess(wait) ? wait.success : 60_000
      if (Result.isFailure(wait)) yield* Effect.logError(wait.failure.message)
      yield* Deferred.await(signal).pipe(
        Effect.timeoutOrElse({ duration: waitMs, orElse: () => Effect.void }),
      )
    }
  })

  yield* scheduler.pipe(Effect.forkIn(scope))

  const tools: ReadonlyArray<Tool> = [
    ...scheduleToolSpecs.map(spec => makeTool(spec, executeSchedule)),
    ...watchToolSpecs.map(spec => makeTool(spec, executeWatch)),
    makeSingleTool(checkinToolSpec, executeCheckin),
    makeSingleTool(settingsToolSpec, executeSettings),
  ]

  return Calendar.of({
    addSchedule,
    listSchedules,
    removeSchedule,
    executeSchedule,
    addWatch,
    listWatches,
    removeWatch,
    executeWatch,
    executeCheckin,
    executeSettings,
    getTimezone,
    setTimezone,
    nextCheckinTimestamp: Effect.fn('Calendar.nextCheckinTimestamp')(function* (agentId: string) {
      const checkin = yield* storeEffect(getCheckin(sql, agentId))
      if (checkin === null) return undefined
      const storedTimezone = yield* storeEffect(getStoredTimezone(sql, agentId))
      const timezone = yield* tryCalendar(() => validateTimezone(storedTimezone))
      return yield* nextCheckinTimestamp(checkin, timezone)
    }),
    occurrences,
    addAgent,
    removeAgent,
    tools,
  })
})
