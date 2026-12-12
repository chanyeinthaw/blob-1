import { Schema } from 'effect'
import { EmptyPayload, OkReply } from './shared.ts'

export const Weekday = Schema.Literals(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'])
export type Weekday = typeof Weekday.Type

export const ScheduleKind = Schema.Literals(['at', 'cron'])
export type ScheduleKind = typeof ScheduleKind.Type

export const ScheduleItem = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  kind: ScheduleKind,
  when: Schema.String,
  timezone: Schema.String,
  nextDue: Schema.Finite,
  target: Schema.NullOr(Schema.String),
})
export type ScheduleItem = typeof ScheduleItem.Type

export const WatchItem = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  until: Schema.NullOr(Schema.Finite),
  target: Schema.NullOr(Schema.String),
})
export type WatchItem = typeof WatchItem.Type

export const CheckinConfig = Schema.Struct({
  every: Schema.Finite,
  days: Schema.Array(Weekday),
  startHour: Schema.Finite,
  endHour: Schema.Finite,
  discordInbox: Schema.Boolean,
})
export type CheckinConfig = typeof CheckinConfig.Type

export const ScheduleOccurrence = Schema.Struct({
  scheduleId: Schema.String,
  at: Schema.Finite,
})
export type ScheduleOccurrence = typeof ScheduleOccurrence.Type

export const ScheduleOccurrenceCursor = Schema.Struct({
  at: Schema.Finite,
  scheduleId: Schema.String,
})
export type ScheduleOccurrenceCursor = typeof ScheduleOccurrenceCursor.Type

export const ScheduleOccurrencesPage = Schema.Struct({
  occurrences: Schema.Array(ScheduleOccurrence),
  nextCursor: Schema.NullOr(ScheduleOccurrenceCursor),
})
export type ScheduleOccurrencesPage = typeof ScheduleOccurrencesPage.Type

export const ScheduleState = Schema.Struct({
  timezone: Schema.String,
  schedules: Schema.Array(ScheduleItem),
  watches: Schema.Array(WatchItem),
  checkin: Schema.NullOr(CheckinConfig),
  nextCheckin: Schema.NullOr(Schema.Finite),
})
export type ScheduleState = typeof ScheduleState.Type

export const scheduleRequests = {
  'schedules.get': { request: EmptyPayload, reply: ScheduleState },
  'schedules.occurrences': {
    request: Schema.Struct({ from: Schema.Finite, to: Schema.Finite }),
    reply: ScheduleOccurrencesPage,
  },
  'schedules.add': {
    request: Schema.Struct({
      text: Schema.String,
      kind: ScheduleKind,
      when: Schema.String,
      timezone: Schema.NullOr(Schema.String),
    }),
    reply: OkReply,
  },
  'schedules.remove': { request: Schema.Struct({ id: Schema.String }), reply: OkReply },
  'watches.add': {
    request: Schema.Struct({
      text: Schema.String,
      until: Schema.NullOr(Schema.String),
    }),
    reply: OkReply,
  },
  'watches.remove': { request: Schema.Struct({ id: Schema.String }), reply: OkReply },
  'checkin.set': {
    request: Schema.Struct({
      every: Schema.Finite,
      days: Schema.Array(Weekday),
      startHour: Schema.Finite,
      endHour: Schema.Finite,
      discordInbox: Schema.Boolean,
    }),
    reply: OkReply,
  },
  'checkin.clear': { request: EmptyPayload, reply: OkReply },
} as const
