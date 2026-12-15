import { Api } from '@blob-1/client/api'
import { CheckinConfig, ScheduleKind, ScheduleState } from '@blob-1/contracts'
import { Machine } from '@typeonce/effect-machine'
import { Effect, Schema } from 'effect'

import { Notify } from '~/lib/notify'

const ScheduleAddInput = Schema.Struct({
  text: Schema.String,
  kind: ScheduleKind,
  when: Schema.String,
  timezone: Schema.NullOr(Schema.String),
})

const WatchAddInput = Schema.Struct({
  text: Schema.String,
  until: Schema.NullOr(Schema.String),
})

const ScheduleAction = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('setTimezone'), timezone: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('setCheckin'), config: CheckinConfig }),
  Schema.Struct({ kind: Schema.Literal('clearCheckin') }),
  Schema.Struct({ kind: Schema.Literal('addSchedule'), payload: ScheduleAddInput }),
  Schema.Struct({ kind: Schema.Literal('removeSchedule'), id: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('addWatch'), payload: WatchAddInput }),
  Schema.Struct({ kind: Schema.Literal('removeWatch'), id: Schema.String }),
])
type ScheduleAction = typeof ScheduleAction.Type

const fetchSchedules = Effect.gen(function* () {
  const api = yield* Api
  return yield* api.request('schedules.get', {}).pipe(Effect.orElseSucceed(() => null))
})

const runScheduleAction = Effect.fn('Schedules.action')(function* (action: ScheduleAction) {
  const api = yield* Api
  const notify = yield* Notify
  const write = (() => {
    switch (action.kind) {
      case 'setTimezone':
        return api.request('general.setTimezone', { timezone: action.timezone })
      case 'setCheckin':
        return api.request('checkin.set', action.config)
      case 'clearCheckin':
        return api.request('checkin.clear', {})
      case 'addSchedule':
        return api.request('schedules.add', action.payload)
      case 'removeSchedule':
        return api.request('schedules.remove', { id: action.id })
      case 'addWatch':
        return api.request('watches.add', action.payload)
      case 'removeWatch':
        return api.request('watches.remove', { id: action.id })
    }
  })()
  return yield* write.pipe(
    Effect.flatMap(() => api.request('schedules.get', {})),
    Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))),
  )
})

export const SchedulesInput = ScheduleState
export type SchedulesInput = typeof SchedulesInput.Type

export const SchedulesStates = Machine.state({
  type: 'parallel',
  fields: {
    data: ScheduleState,
    mutationSeq: Schema.Finite,
  },
  states: {
    Sync: {
      states: {
        Idle: {},
        Refreshing: {},
      },
    },
    Action: {
      states: {
        Idle: {},
        Working: { fields: { action: ScheduleAction } },
      },
    },
  },
})

export const SchedulesEvents = Machine.events({
  Refresh: {},
  SetTimezone: { timezone: Schema.String },
  SetCheckin: { config: CheckinConfig },
  ClearCheckin: {},
  AddSchedule: { payload: ScheduleAddInput },
  RemoveSchedule: { id: Schema.String },
  AddWatch: { payload: WatchAddInput },
  RemoveWatch: { id: Schema.String },
})

/** Manages scheduled jobs, watches, check-ins, and timezone updates in Effect. */
export const SchedulesMachine = Machine.make({
  id: 'Schedules',
  root: SchedulesStates,
  events: SchedulesEvents,
  input: SchedulesInput,
  effects: { fetchSchedules, runScheduleAction },
}).handle({
  root: ({ input }) => ({ data: input, mutationSeq: 0 }),
  states: {
    Sync: {
      initial: { target: 'Sync.Idle' },
      states: {
        Idle: { on: { Refresh: { target: 'Sync.Refreshing' } } },
        Refreshing: {
          invoke: {
            src: 'fetchSchedules',
            onDone: {
              target: 'Sync.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: output === null ? root : { ...root, data: output },
              }),
            },
          },
        },
      },
    },
    Action: {
      initial: { target: 'Action.Idle' },
      states: {
        Idle: {
          on: {
            SetTimezone: {
              target: 'Action.Working',
              data: ({ event }) => ({
                action: { kind: 'setTimezone', timezone: event.timezone },
              }),
            },
            SetCheckin: {
              target: 'Action.Working',
              data: ({ event }) => ({
                action: { kind: 'setCheckin', config: event.config },
              }),
            },
            ClearCheckin: {
              target: 'Action.Working',
              data: () => ({ action: { kind: 'clearCheckin' } }),
            },
            AddSchedule: {
              target: 'Action.Working',
              data: ({ event }) => ({
                action: { kind: 'addSchedule', payload: event.payload },
              }),
            },
            RemoveSchedule: {
              target: 'Action.Working',
              data: ({ event }) => ({
                action: { kind: 'removeSchedule', id: event.id },
              }),
            },
            AddWatch: {
              target: 'Action.Working',
              data: ({ event }) => ({
                action: { kind: 'addWatch', payload: event.payload },
              }),
            },
            RemoveWatch: {
              target: 'Action.Working',
              data: ({ event }) => ({
                action: { kind: 'removeWatch', id: event.id },
              }),
            },
          },
        },
        Working: {
          invoke: {
            src: 'runScheduleAction',
            input: ({ state }) => state.action,
            onDone: {
              target: 'Action.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update:
                  output === null ? root : { data: output, mutationSeq: root.mutationSeq + 1 },
              }),
            },
          },
        },
      },
    },
  },
})
