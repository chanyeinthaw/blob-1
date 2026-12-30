import { Api } from '@blob-1/client/api'
import { CheckinConfig, ScheduleKind } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { GeneralQuery, ScheduleOccurrencesQuery, SchedulesQuery } from '~/lib/queries'

export const CalendarView = Schema.Literals(['week', 'month'])

export type CalendarView = typeof CalendarView.Type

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

export const SchedulesMessage = UiSchema.TaggedEnum({
  RefreshRequested: {},
  ToggledCheckins: {},
  ClockTick: {},
  ClickedToday: {},
  ClickedPrev: {},
  ClickedNext: {},
  ChangedView: { view: CalendarView },
  RunAction: { action: ScheduleAction },
  ActionDone: {},
  SelectedEvent: { id: Schema.NullOr(Schema.String) },
  OpenedAddSchedule: { prefillWhen: Schema.NullOr(Schema.String) },
  ClosedAddSchedule: {},
  SetAddScheduleField: {
    field: Schema.Literals(['text', 'when', 'timezone']),
    value: Schema.String,
  },
  SetAddScheduleKind: { kind: ScheduleKind },
  SubmittedAddSchedule: {},
  OpenedAddWatch: {},
  ClosedAddWatch: {},
  SetAddWatchField: {
    field: Schema.Literals(['text', 'until']),
    value: Schema.String,
  },
  SubmittedAddWatch: {},
  SelectedWatch: { id: Schema.NullOr(Schema.String) },
  TypedCheckinMinutes: { value: Schema.String },
  SubmittedCheckinMinutes: { config: CheckinConfig },
})

export class RunScheduleAction extends Command.Service<RunScheduleAction>()('schedules/Action', {
  args: { action: ScheduleAction },
  success: SchedulesMessage,
  invalidates: () => [SchedulesQuery, ScheduleOccurrencesQuery, GeneralQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ action }) => {
        const write = (() => {
          switch (action.kind) {
            case 'setTimezone':
              return api
                .request('general.setTimezone', { timezone: action.timezone })
                .pipe(Effect.asVoid)
            case 'setCheckin':
              return api.request('checkin.set', action.config).pipe(Effect.asVoid)
            case 'clearCheckin':
              return api.request('checkin.clear', {}).pipe(Effect.asVoid)
            case 'addSchedule':
              return api.request('schedules.add', action.payload).pipe(Effect.asVoid)
            case 'removeSchedule':
              return api.request('schedules.remove', { id: action.id }).pipe(Effect.asVoid)
            case 'addWatch':
              return api.request('watches.add', action.payload).pipe(Effect.asVoid)
            case 'removeWatch':
              return api.request('watches.remove', { id: action.id }).pipe(Effect.asVoid)
          }
        })()
        return write.pipe(
          Effect.match({
            onSuccess: () => SchedulesMessage.ActionDone(),
            onFailure: () => SchedulesMessage.ActionDone(),
          }),
        )
      }
    }),
  )
}
