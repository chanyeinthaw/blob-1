import { Api } from '@blob-1/client/api'
import {
  CheckinConfig,
  type ScheduleItem,
  ScheduleKind,
  ScheduleOccurrence,
  ScheduleState,
  type WatchItem,
  type Weekday,
} from '@blob-1/contracts'
import { Effect, Schema, Stream } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, Mount, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Dialog } from 'effect/ui/kit'

import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  EyeIcon,
  PlusIcon,
  RepeatIcon,
} from '~/components/icons'
import { FieldError, FieldRow, Framed, PageError, panelClassName } from '~/components/layout/Page'
import { PhoneHeader } from '~/components/layout/Phone'
import { PanelNavigation } from '~/components/layout/PanelToolbar'
import { Picker } from '~/components/Picker'
import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
import { Select } from '~/components/ui/Select'
import { Switch } from '~/components/ui/Switch'
import {
  buttonClass,
  dialogBackdropClass,
  dialogFooterClass,
  dialogHeaderClass,
  dialogPopupClass,
  dialogTitleClass,
  dialogViewportClass,
  inputClass,
  textareaClass,
} from '~/components/ui/styles'
import {
  GeneralQuery,
  InvalidateQueries,
  ScheduleOccurrencesQuery,
  SchedulesQuery,
  queryErrorMessage,
  queryValue,
} from '~/lib/queries'
import { cn } from '~/lib/utils'

import {
  type DayCell,
  addDays,
  addMonths,
  buildMonthCells,
  buildWeekCells,
  cellsUtcRange,
  formatMonthTitle,
  formatSlotLocal,
  formatWeekTitle,
  pad2,
  toZonedDate,
} from './calendarMath'

const CalendarView = Schema.Literals(['week', 'month'])
type CalendarView = typeof CalendarView.Type

const ALL_WEEKDAYS: ReadonlyArray<{
  readonly id: Weekday
  readonly short: string
  readonly name: string
}> = [
  { id: 'sun', short: 'S', name: 'Sunday' },
  { id: 'mon', short: 'M', name: 'Monday' },
  { id: 'tue', short: 'T', name: 'Tuesday' },
  { id: 'wed', short: 'W', name: 'Wednesday' },
  { id: 'thu', short: 'T', name: 'Thursday' },
  { id: 'fri', short: 'F', name: 'Friday' },
  { id: 'sat', short: 'S', name: 'Saturday' },
]

const INTERVAL_PRESETS: ReadonlyArray<{ readonly seconds: number; readonly label: string }> = [
  { seconds: 900, label: '15m' },
  { seconds: 1800, label: '30m' },
  { seconds: 3600, label: '1h' },
  { seconds: 7200, label: '2h' },
  { seconds: 14400, label: '4h' },
]

const CRON_PRESETS: ReadonlyArray<{ readonly label: string; readonly cron: string }> = [
  { label: 'Daily 9am', cron: '0 9 * * *' },
  { label: 'Weekdays 9am', cron: '0 9 * * 1-5' },
  { label: 'Hourly', cron: '0 * * * *' },
]

const DEFAULT_CHECKIN: CheckinConfig = {
  every: 1800,
  days: ['mon', 'tue', 'wed', 'thu', 'fri'],
  startHour: 9,
  endHour: 22,
  discordInbox: true,
}

const HOURS_24 = Array.from({ length: 24 }, (_, i) => i)
const HOUR_HEIGHT = 56
const CARD_HEIGHT = 54
const MONTH_HEADERS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const HOUR_OPTIONS = Array.from({ length: 25 }, (_, i) => ({
  value: String(i),
  label: `${pad2(i)}:00`,
}))
const TIMEZONE_ITEMS = (() => {
  const zones = Intl.supportedValuesOf('timeZone')
  const all = zones.includes('UTC') ? zones : ['UTC', ...zones]
  return all.map(z => ({ value: z, label: z }))
})()

function formatTimestamp(seconds: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone,
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(seconds * 1000))
  } catch {
    return new Date(seconds * 1000).toLocaleString()
  }
}

function formatInterval(seconds: number): string {
  if (seconds % 86400 === 0) return `${seconds / 86400}d`
  if (seconds % 3600 === 0) return `${seconds / 3600}h`
  return `${Math.round(seconds / 60)}m`
}

interface CalendarEvent {
  readonly key: string
  readonly schedule: ScheduleItem
  readonly at: number
  readonly dayKey: string
  readonly hour: number
  readonly minute: number
  readonly timeLabel: string
}

function buildEventsByDay(
  schedules: ReadonlyArray<ScheduleItem>,
  occurrences: ReadonlyArray<ScheduleOccurrence>,
  timeZone: string,
): Map<string, Array<CalendarEvent>> {
  const byId = new Map(schedules.map(item => [item.id, item]))
  const grouped = new Map<string, Array<CalendarEvent>>()
  for (const occ of occurrences) {
    const schedule = byId.get(occ.scheduleId)
    if (schedule === undefined) continue
    const zoned = toZonedDate(occ.at, timeZone)
    const event: CalendarEvent = {
      key: `${occ.scheduleId}:${occ.at}`,
      schedule,
      at: occ.at,
      dayKey: zoned.key,
      hour: zoned.hour,
      minute: zoned.minute,
      timeLabel: `${pad2(zoned.hour)}:${pad2(zoned.minute)}`,
    }
    const list = grouped.get(zoned.key)
    if (list === undefined) grouped.set(zoned.key, [event])
    else list.push(event)
  }
  return grouped
}

function groupDayBuckets(dayEvents: ReadonlyArray<CalendarEvent>) {
  const maxTop = 24 * HOUR_HEIGHT - CARD_HEIGHT
  const sorted = dayEvents
    .map(ev => ({
      ev,
      topPx: Math.min(((ev.hour * 60 + ev.minute) / 60) * HOUR_HEIGHT, maxTop),
    }))
    .toSorted((a, b) => a.topPx - b.topPx || a.ev.at - b.ev.at)
  const groups: Array<{ readonly topPx: number; readonly events: Array<CalendarEvent> }> = []
  for (const { ev, topPx } of sorted) {
    const last = groups.at(-1)
    if (last !== undefined && topPx - last.topPx < CARD_HEIGHT) last.events.push(ev)
    else groups.push({ topPx, events: [ev] })
  }
  return groups.map(group => ({
    key: group.events[0]?.key ?? String(group.topPx),
    topPx: group.topPx,
    events: group.events,
  }))
}

const ScrollWeekTo7Am = Mount.makeStream('ScrollWeekTo7Am', {}, (node: HTMLDivElement) =>
  Stream.unwrap(
    Effect.sync(() => {
      node.scrollTop = 7 * HOUR_HEIGHT
      return Stream.never
    }),
  ),
)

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

const AnchorSchema = Schema.Struct({
  year: Schema.Int,
  month: Schema.Int,
  day: Schema.Int,
})

/** Holds the card's place under the title strip until the page has its data. */
const unloadedClassName = cn(panelClassName, 'linear-canvas md:mt-[38px] md:mr-2 md:mb-2')

const SchedulesMessage = UiSchema.TaggedEnum({
  RefreshRequested: {},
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

function visibleGrid(
  view: CalendarView,
  anchor: { readonly year: number; readonly month: number; readonly day: number },
  todayKey: string,
) {
  const cells =
    view === 'week' ? buildWeekCells(anchor, todayKey) : buildMonthCells(anchor, todayKey)
  const title = view === 'week' ? formatWeekTitle(cells) : formatMonthTitle(anchor)
  return { cells, title, range: cellsUtcRange(cells) }
}

export const SchedulesPage = Html.component({
  name: 'SchedulesPage',
  model: Schema.Struct({
    nowSeconds: Schema.Int,
    view: CalendarView,
    anchor: Schema.NullOr(AnchorSchema),
    busy: Schema.Boolean,
    selectedId: Schema.NullOr(Schema.String),
    addScheduleOpen: Schema.Boolean,
    addScheduleKind: ScheduleKind,
    addScheduleText: Schema.String,
    addScheduleWhen: Schema.String,
    addScheduleTimezone: Schema.String,
    addScheduleError: Schema.NullOr(Schema.String),
    addWatchOpen: Schema.Boolean,
    addWatchText: Schema.String,
    addWatchUntil: Schema.String,
    selectedWatchId: Schema.NullOr(Schema.String),
    checkinMinutes: Schema.String,
  }),
  message: SchedulesMessage,
  queries: {
    schedules: {
      query: SchedulesQuery,
      args: () => ({}),
    },
    occurrences: {
      query: ScheduleOccurrencesQuery,
      args: ({ model, queries }) => {
        if (!AsyncResult.isSuccess(queries.schedules)) return undefined
        const today = toZonedDate(model.nowSeconds, queries.schedules.value.timezone)
        const anchor = model.anchor ?? { year: today.year, month: today.month, day: today.day }
        const { range } = visibleGrid(model.view, anchor, today.key)
        return { from: range.start, to: range.end }
      },
    },
  },
}).make({
  init: () => ({
    nowSeconds: Math.floor(Date.now() / 1000),
    view: 'week' as const,
    anchor: null,
    busy: false,
    selectedId: null,
    addScheduleOpen: false,
    addScheduleKind: 'at' as const,
    addScheduleText: '',
    addScheduleWhen: '',
    addScheduleTimezone: 'UTC',
    addScheduleError: null,
    addWatchOpen: false,
    addWatchText: '',
    addWatchUntil: '',
    selectedWatchId: null,
    checkinMinutes: '',
  }),
  subscriptions: () => [
    Subscription.make(
      'schedules-clock',
      Stream.tick('60 seconds').pipe(Stream.as(SchedulesMessage.ClockTick())),
    ),
  ],
  update: {
    RefreshRequested: $ =>
      $.run(InvalidateQueries.make({ keys: ['schedule'] }).pipe(Command.asNoop)),
    ClockTick: $ => $.evolve({ nowSeconds: Math.floor(Date.now() / 1000) }),
    ClickedToday: $ => $.evolve({ anchor: null }),
    ClickedPrev: $ => {
      if (!AsyncResult.isSuccess($.queries.schedules)) return $.model
      const today = toZonedDate($.model.nowSeconds, $.queries.schedules.value.timezone)
      const current = $.model.anchor ?? { year: today.year, month: today.month, day: today.day }
      const anchor = $.model.view === 'week' ? addDays(current, -7) : addMonths(current, -1)
      return $.evolve({ anchor })
    },
    ClickedNext: $ => {
      if (!AsyncResult.isSuccess($.queries.schedules)) return $.model
      const today = toZonedDate($.model.nowSeconds, $.queries.schedules.value.timezone)
      const current = $.model.anchor ?? { year: today.year, month: today.month, day: today.day }
      const anchor = $.model.view === 'week' ? addDays(current, 7) : addMonths(current, 1)
      return $.evolve({ anchor })
    },
    ChangedView: ($, { view }) => $.evolve({ view }),
    RunAction: ($, { action }) => $.evolve({ busy: true }).run(RunScheduleAction.make({ action })),
    ActionDone: $ => $.evolve({ busy: false }),
    SelectedEvent: ($, { id }) => $.evolve({ selectedId: id }),
    OpenedAddSchedule: ($, { prefillWhen }) =>
      $.evolve({
        addScheduleOpen: true,
        addScheduleKind: 'at',
        addScheduleText: '',
        addScheduleWhen: prefillWhen ?? '',
        addScheduleTimezone: AsyncResult.isSuccess($.queries.schedules)
          ? $.queries.schedules.value.timezone
          : 'UTC',
        addScheduleError: null,
      }),
    ClosedAddSchedule: $ => $.evolve({ addScheduleOpen: false, addScheduleError: null }),
    SetAddScheduleField: ($, { field, value }) =>
      field === 'text'
        ? $.evolve({ addScheduleText: value, addScheduleError: null })
        : field === 'when'
          ? $.evolve({ addScheduleWhen: value, addScheduleError: null })
          : $.evolve({ addScheduleTimezone: value, addScheduleError: null }),
    SetAddScheduleKind: ($, { kind }) =>
      $.evolve({
        addScheduleKind: kind,
        addScheduleWhen: kind === 'cron' ? '0 9 * * *' : $.model.addScheduleWhen,
        addScheduleError: null,
      }),
    SubmittedAddSchedule: $ => {
      const text = $.model.addScheduleText.trim()
      const when = $.model.addScheduleWhen.trim()
      if (!text || !when) {
        return $.evolve({ addScheduleError: 'Task and schedule time are required.' })
      }
      return $.evolve({ addScheduleOpen: false, busy: true, addScheduleError: null }).run(
        RunScheduleAction.make({
          action: {
            kind: 'addSchedule',
            payload: {
              text,
              kind: $.model.addScheduleKind,
              when,
              timezone: $.model.addScheduleTimezone || null,
            },
          },
        }),
      )
    },
    OpenedAddWatch: $ => $.evolve({ addWatchOpen: true, addWatchText: '', addWatchUntil: '' }),
    ClosedAddWatch: $ => $.evolve({ addWatchOpen: false }),
    SetAddWatchField: ($, { field, value }) =>
      field === 'text' ? $.evolve({ addWatchText: value }) : $.evolve({ addWatchUntil: value }),
    SelectedWatch: ($, { id }) => $.evolve({ selectedWatchId: id }),
    TypedCheckinMinutes: ($, { value }) => $.evolve({ checkinMinutes: value }),
    SubmittedCheckinMinutes: ($, { config }) =>
      $.evolve({ checkinMinutes: '', busy: true }).run(
        RunScheduleAction.make({
          action: {
            kind: 'setCheckin',
            config: { ...config, every: Number($.model.checkinMinutes) * 60 },
          },
        }),
      ),
    SubmittedAddWatch: $ => {
      const text = $.model.addWatchText.trim()
      if (!text) return $.model
      const until = $.model.addWatchUntil.trim() || null
      return $.evolve({ addWatchOpen: false, busy: true }).run(
        RunScheduleAction.make({
          action: { kind: 'addWatch', payload: { text, until } },
        }),
      )
    },
  },
  view: (h, model) => {
    const schedulesResult = h.queries.schedules
    const data = queryValue(schedulesResult)
    if (data === undefined) {
      if (AsyncResult.isFailure(schedulesResult)) {
        const message = queryErrorMessage(schedulesResult, 'Failed to load schedules')
        return h.div
          .class(cn(unloadedClassName, 'items-center justify-center p-6'))
          .children(PageError(h, message, SchedulesMessage.RefreshRequested()))
      }
      return h.div.class(unloadedClassName)
    }
    const occurrences = queryValue(h.queries.occurrences)?.occurrences ?? []
    const today = toZonedDate(model.nowSeconds, data.timezone)
    const anchor = model.anchor ?? { year: today.year, month: today.month, day: today.day }
    const { cells, title } = visibleGrid(model.view, anchor, today.key)
    const selectedSchedule = data.schedules.find(s => s.id === model.selectedId) ?? null

    const toolbar = PanelNavigation(
      h,
      h.div.class('contents').children(
        h.button
          .attrs({ type: 'button' })
          .class(buttonClass({ variant: 'secondary', size: 'sm' }))
          .on('click', SchedulesMessage.ClickedToday())
          .children('Today'),
        h.div.class('flex items-center').children(
          h.button
            .attrs({
              type: 'button',
              'aria-label': model.view === 'week' ? 'Previous week' : 'Previous month',
            })
            .class(buttonClass({ variant: 'ghost', size: 'icon-sm' }))
            .on('click', SchedulesMessage.ClickedPrev())
            .children(ChevronLeftIcon(h, { className: 'size-4' })),
          h.button
            .attrs({
              type: 'button',
              'aria-label': model.view === 'week' ? 'Next week' : 'Next month',
            })
            .class(buttonClass({ variant: 'ghost', size: 'icon-sm' }))
            .on('click', SchedulesMessage.ClickedNext())
            .children(ChevronRightIcon(h, { className: 'size-4' })),
        ),
        h.h1.class('mr-auto truncate px-1 text-[13px] font-medium text-foreground').children(title),
        Picker(h, {
          key: 'sched-tz',
          props: {
            items: TIMEZONE_ITEMS,
            value: data.timezone,
            ariaLabel: `Change timezone (${data.timezone})`,
            className: 'w-36 shrink-0',
            triggerClassName: 'h-7 text-xs text-muted-foreground',
          },
          onEmit: {
            Changed: ({ value }) =>
              value && value !== data.timezone
                ? SchedulesMessage.RunAction({
                    action: { kind: 'setTimezone', timezone: value },
                  })
                : undefined,
          },
        }),
        h.div
          .attrs({ role: 'tablist', 'aria-label': 'Calendar view' })
          .class('inline-flex h-7 items-center gap-0.5 rounded-[8px] bg-secondary p-0.5')
          .children(
            (['week', 'month'] as const).map(v =>
              h.button
                .key(v)
                .attrs({
                  type: 'button',
                  role: 'tab',
                  'aria-selected': model.view === v ? 'true' : 'false',
                })
                .class(
                  cn(
                    'h-full rounded-[6px] px-2.5 text-[12px] font-medium transition-colors',
                    model.view === v
                      ? 'bg-card text-foreground shadow-[var(--shadow-card)]'
                      : 'text-muted-foreground hover:text-foreground',
                  ),
                )
                .on('click', SchedulesMessage.ChangedView({ view: v }))
                .children(v === 'week' ? 'Week' : 'Month'),
            ),
          ),
        h.button
          .attrs({ type: 'button' })
          .disabled(model.busy)
          .class(buttonClass({ size: 'sm' }))
          .on('click', SchedulesMessage.OpenedAddSchedule({ prefillWhen: null }))
          .children(PlusIcon(h, { className: 'size-3.5' }), 'New'),
      ),
    )

    const content = h.div
      .class(cn(panelClassName, 'flex-col overflow-auto @3xl/calendar:flex-row'))
      .children(
        h.div
          .class(
            'hidden h-[46dvh] min-h-[300px] max-h-[420px] min-w-0 flex-col md:flex @3xl/calendar:h-auto @3xl/calendar:max-h-none @3xl/calendar:min-h-0 @3xl/calendar:flex-1',
          )
          .children(
            model.view === 'week'
              ? renderWeekCalendar(h, cells, data, occurrences, model.nowSeconds)
              : renderMonthCalendar(h, cells, data, occurrences),
          ),
        h.aside
          .class(
            'flex shrink-0 flex-col gap-4 px-4 pt-1 pb-[calc(1.5rem+var(--mobile-nav-clearance))] max-md:*:rounded-[22px] max-md:*:bg-card max-md:*:shadow-[var(--shadow-card)] md:gap-0 md:divide-y md:divide-border/80 md:border-t md:border-border/80 md:p-0 @3xl/calendar:w-80 @3xl/calendar:overflow-y-auto @3xl/calendar:border-t-0 @3xl/calendar:border-l',
          )
          .children(
            renderCheckinSidebar(h, data, model.busy, model.checkinMinutes),
            h.div.class('p-4').children(
              h.div.class('mb-2 flex items-center justify-between gap-2').children(
                h.h2.class('text-sm font-semibold').children('Scheduled jobs'),
                h.button
                  .attrs({ type: 'button' })
                  .disabled(model.busy)
                  .class(buttonClass({ variant: 'secondary', size: 'xs' }))
                  .on('click', SchedulesMessage.OpenedAddSchedule({ prefillWhen: null }))
                  .children(PlusIcon(h, { className: 'size-3' }), 'Add'),
              ),
              data.schedules.length === 0
                ? h.p.class('py-1.5 text-xs text-muted-foreground').children('No scheduled jobs.')
                : h.ul
                    .class('flex flex-col divide-y divide-border/60')
                    .children(data.schedules.map(item => renderScheduleRow(h, item, model.busy))),
            ),
            h.div.class('p-4').children(
              h.div.class('mb-2 flex items-center justify-between gap-2').children(
                h.h2.class('text-sm font-semibold').children('Watches'),
                h.button
                  .attrs({ type: 'button' })
                  .disabled(model.busy)
                  .class(buttonClass({ variant: 'secondary', size: 'xs' }))
                  .on('click', SchedulesMessage.OpenedAddWatch())
                  .children(PlusIcon(h, { className: 'size-3' }), 'Add'),
              ),
              data.watches.length === 0
                ? h.p
                    .class('py-1.5 text-xs text-muted-foreground')
                    .children('Nothing being watched.')
                : h.ul
                    .class('flex flex-col divide-y divide-border/60')
                    .children(
                      data.watches.map(item => renderWatchRow(h, item, data.timezone, model.busy)),
                    ),
            ),
          ),
        renderScheduleDetailDialog(h, selectedSchedule, model.busy),
        renderWatchDetailDialog(h, data.watches, model.selectedWatchId, data.timezone, model.busy),
        renderAddScheduleDialog(h, model),
        renderAddWatchDialog(h, model),
      )

    return Framed(
      h,
      h.div
        .class('shrink-0')
        .children(
          PhoneHeader(h, { middle: h.span.children('Schedules') }),
          h.div.class('hidden md:block').children(toolbar),
        ),
      content,
    )
  },
})

function renderWeekCalendar(
  h: Html.H<typeof SchedulesMessage.Type>,
  cells: ReadonlyArray<DayCell>,
  data: ScheduleState,
  occurrences: ReadonlyArray<ScheduleOccurrence>,
  nowSeconds: number,
) {
  const eventsByDay = buildEventsByDay(data.schedules, occurrences, data.timezone)
  const nowZoned = toZonedDate(nowSeconds, data.timezone)
  const nowMinutes = nowZoned.hour * 60 + nowZoned.minute

  return h.div.class('flex min-h-0 flex-1 flex-col overflow-hidden').children(
    h.div
      .class(
        'grid shrink-0 grid-cols-[52px_repeat(7,minmax(0,1fr))] border-b border-border/80 bg-background',
      )
      .children(
        h.div.class('border-r border-border/60'),
        ...cells.map(cell => {
          const checkinActive = data.checkin !== null && data.checkin.days.includes(cell.weekday)
          return h.div
            .key(cell.key)
            .class(
              'flex flex-col items-center justify-center gap-0.5 border-r border-border/60 py-2 last:border-r-0',
            )
            .children(
              h.span
                .class(
                  'flex items-center gap-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase',
                )
                .children(
                  cell.weekdayShort,
                  checkinActive
                    ? h.span.attrs({ 'aria-hidden': 'true' }).class('size-1.5 rounded-full bg-ok')
                    : null,
                ),
              h.span
                .class(
                  cn(
                    'grid size-7 place-items-center rounded-full text-sm font-semibold',
                    cell.isToday ? 'bg-primary text-primary-foreground' : 'text-foreground',
                  ),
                )
                .children(String(cell.day)),
            )
        }),
      ),
    h.div
      .class('min-h-0 flex-1 overflow-y-auto')
      .onMount(ScrollWeekTo7Am())
      .children(
        h.div
          .attrs({ style: `height: ${24 * HOUR_HEIGHT}px` })
          .class('relative grid grid-cols-[52px_repeat(7,minmax(0,1fr))]')
          .children(
            h.div.class('relative border-r border-border/60 bg-background').children(
              HOURS_24.map(hour =>
                h.div
                  .key(String(hour))
                  .attrs({ style: `height: ${HOUR_HEIGHT}px` })
                  .class('relative pr-2 text-right')
                  .children(
                    hour === 0
                      ? null
                      : h.span
                          .class(
                            'absolute -top-2 right-2 font-mono text-[10px] text-muted-foreground',
                          )
                          .children(`${pad2(hour)}:00`),
                  ),
              ),
            ),
            ...cells.map(cell => {
              const dayEvents = eventsByDay.get(cell.key) ?? []
              const checkinActive =
                data.checkin !== null && data.checkin.days.includes(cell.weekday)
              return h.div
                .key(cell.key)
                .class('relative border-r border-border/60 last:border-r-0')
                .children(
                  ...HOURS_24.map(hour =>
                    h.button
                      .key(String(hour))
                      .attrs({
                        type: 'button',
                        'aria-label': `Schedule on ${cell.key} at ${pad2(hour)}:00`,
                        style: `height: ${HOUR_HEIGHT}px`,
                      })
                      .class(
                        'block w-full border-b border-border/40 text-left transition-colors hover:bg-muted/40',
                      )
                      .on(
                        'click',
                        SchedulesMessage.OpenedAddSchedule({
                          prefillWhen: formatSlotLocal(cell, hour),
                        }),
                      ),
                  ),
                  checkinActive && data.checkin !== null
                    ? h.div
                        .attrs({
                          'aria-hidden': 'true',
                          style: `top: ${data.checkin.startHour * HOUR_HEIGHT}px; height: ${(data.checkin.endHour - data.checkin.startHour) * HOUR_HEIGHT}px`,
                        })
                        .class('pointer-events-none absolute inset-x-0 bg-ok/[0.08]')
                    : null,
                  cell.isToday
                    ? h.div
                        .attrs({
                          'aria-hidden': 'true',
                          style: `top: ${(nowMinutes / 60) * HOUR_HEIGHT}px`,
                        })
                        .class('pointer-events-none absolute inset-x-0 z-10 flex items-center')
                        .children(
                          h.span.class('-ml-1 size-2 rounded-full bg-destructive'),
                          h.span.class('h-[1.5px] flex-1 bg-destructive'),
                        )
                    : null,
                  ...groupDayBuckets(dayEvents).map(bucket => {
                    const primary = bucket.events[0]
                    if (!primary) return null
                    const extraCount = bucket.events.length - 1
                    return h.div
                      .key(bucket.key)
                      .attrs({ style: `top: ${bucket.topPx}px` })
                      .class('absolute inset-x-0.5 z-20 flex flex-col gap-0.5 sm:inset-x-1')
                      .children(
                        h.button
                          .attrs({ type: 'button', style: `height: ${CARD_HEIGHT}px` })
                          .class(
                            cn(
                              'flex w-full flex-col overflow-hidden rounded-lg border px-1.5 py-1 text-left shadow-xs transition-colors sm:px-2',
                              primary.schedule.kind === 'cron'
                                ? 'border-primary/25 bg-[color-mix(in_oklch,var(--background)_92%,var(--primary))] text-foreground'
                                : 'border-border bg-background text-foreground hover:bg-muted',
                            ),
                          )
                          .on('click', SchedulesMessage.SelectedEvent({ id: primary.schedule.id }))
                          .children(
                            h.span
                              .class(
                                'flex min-w-0 items-center justify-between gap-1 font-mono text-[10px] font-medium text-muted-foreground',
                              )
                              .children(
                                h.span.class('flex min-w-0 items-center gap-1 truncate').children(
                                  primary.schedule.kind === 'cron'
                                    ? RepeatIcon(h, {
                                        className: 'hidden size-2.5 shrink-0 sm:inline-block',
                                      })
                                    : ClockIcon(h, {
                                        className: 'hidden size-2.5 shrink-0 sm:inline-block',
                                      }),
                                  h.span.class('truncate').children(primary.timeLabel),
                                ),
                                extraCount > 0
                                  ? h.span
                                      .class(
                                        'shrink-0 rounded-full bg-primary/15 px-1 text-[9px] font-semibold text-foreground',
                                      )
                                      .children(`+${extraCount}`)
                                  : null,
                              ),
                            h.span
                              .class(
                                'line-clamp-2 w-full text-[11px] leading-tight font-medium break-words [overflow-wrap:anywhere] sm:text-xs',
                              )
                              .children(primary.schedule.text),
                          ),
                      )
                  }),
                )
            }),
          ),
      ),
  )
}

function renderMonthCalendar(
  h: Html.H<typeof SchedulesMessage.Type>,
  cells: ReadonlyArray<DayCell>,
  data: ScheduleState,
  occurrences: ReadonlyArray<ScheduleOccurrence>,
) {
  const eventsByDay = buildEventsByDay(data.schedules, occurrences, data.timezone)
  const weeks = cells.length / 7
  return h.div.class('flex min-h-0 flex-1 flex-col overflow-hidden').children(
    h.div
      .class('grid shrink-0 grid-cols-7 border-b border-border/80 bg-background')
      .children(
        MONTH_HEADERS.map(label =>
          h.div
            .key(label)
            .class(
              'border-r border-border/60 py-2 text-center text-[11px] font-medium tracking-wide text-muted-foreground uppercase last:border-r-0',
            )
            .children(label),
        ),
      ),
    h.div
      .attrs({ style: `grid-template-rows: repeat(${weeks}, minmax(64px, 1fr))` })
      .class('grid min-h-0 flex-1 grid-cols-7 overflow-y-auto')
      .children(
        cells.map(cell => {
          const dayEvents = eventsByDay.get(cell.key) ?? []
          const checkinActive = data.checkin !== null && data.checkin.days.includes(cell.weekday)
          return h.div
            .key(cell.key)
            .class(
              cn(
                'flex min-w-0 flex-col border-r border-b border-border/60 p-1.5 last:border-r-0',
                !cell.inMonth && 'bg-muted/25 text-muted-foreground',
              ),
            )
            .children(
              h.div.class('mb-1 flex items-center justify-between').children(
                h.button
                  .attrs({ type: 'button' })
                  .class(
                    cn(
                      'grid size-6 place-items-center rounded-full text-xs font-medium transition-colors',
                      cell.isToday ? 'bg-primary text-primary-foreground' : 'hover:bg-muted',
                    ),
                  )
                  .on(
                    'click',
                    SchedulesMessage.OpenedAddSchedule({ prefillWhen: formatSlotLocal(cell, 9) }),
                  )
                  .children(String(cell.day)),
                checkinActive
                  ? h.span.attrs({ 'aria-hidden': 'true' }).class('size-1.5 rounded-full bg-ok')
                  : null,
              ),
              h.div.class('flex min-w-0 flex-col gap-1').children(
                dayEvents.slice(0, 3).map(ev =>
                  h.button
                    .key(ev.key)
                    .attrs({ type: 'button' })
                    .class(
                      cn(
                        'flex w-full items-center gap-1 truncate rounded-md px-1.5 py-0.5 text-left text-[11px] font-medium transition-colors',
                        ev.schedule.kind === 'cron'
                          ? 'bg-primary/10 text-foreground hover:bg-primary/15'
                          : 'bg-muted text-foreground hover:bg-muted/80',
                      ),
                    )
                    .on('click', SchedulesMessage.SelectedEvent({ id: ev.schedule.id }))
                    .children(
                      h.span
                        .class('shrink-0 font-mono text-[10px] text-muted-foreground')
                        .children(ev.timeLabel),
                      h.span.class('truncate').children(ev.schedule.text),
                    ),
                ),
                dayEvents.length > 3
                  ? h.span
                      .class('px-1 text-[10px] font-medium text-muted-foreground')
                      .children(`+${dayEvents.length - 3} more`)
                  : null,
              ),
            )
        }),
      ),
  )
}

function renderCheckinSidebar(
  h: Html.H<typeof SchedulesMessage.Type>,
  data: ScheduleState,
  busy: boolean,
  minutes: string,
) {
  const config = data.checkin
  return h.div.class('p-4').children(
    h.div.class('mb-2.5 flex items-center justify-between gap-2').children(
      h.div
        .class('flex items-center gap-2')
        .children(
          h.h2.class('text-sm font-semibold').children('Check-ins'),
          config !== null
            ? h.span.attrs({ 'aria-hidden': 'true' }).class('size-2 rounded-full bg-ok')
            : null,
        ),
      Switch(h, {
        key: 'checkin-en',
        props: { checked: config !== null, disabled: busy, ariaLabel: 'Enable check-ins' },
        onEmit: {
          CheckedChanged: ({ checked }) =>
            SchedulesMessage.RunAction({
              action: checked
                ? { kind: 'setCheckin', config: DEFAULT_CHECKIN }
                : { kind: 'clearCheckin' },
            }),
        },
      }),
    ),
    config === null
      ? h.p.class('py-1 text-xs text-muted-foreground').children('Check-ins are off.')
      : h.div.class('space-y-3').children(
          data.nextCheckin !== null
            ? h.p
                .class('text-xs text-muted-foreground')
                .children(`Next: ${formatTimestamp(data.nextCheckin, data.timezone)}`)
            : null,
          h.div.class('space-y-1.5').children(
            h.div
              .class('flex items-center justify-between text-xs text-muted-foreground')
              .children(
                h.span.children('Every'),
                h.span.class('font-mono text-foreground').children(formatInterval(config.every)),
              ),
            h.div.class('flex flex-wrap gap-1').children(
              INTERVAL_PRESETS.map(preset =>
                h.button
                  .key(String(preset.seconds))
                  .attrs({ type: 'button' })
                  .disabled(busy)
                  .class(
                    buttonClass({
                      variant: config.every === preset.seconds ? 'default' : 'secondary',
                      size: 'xs',
                    }),
                  )
                  .on(
                    'click',
                    SchedulesMessage.RunAction({
                      action: { kind: 'setCheckin', config: { ...config, every: preset.seconds } },
                    }),
                  )
                  .children(preset.label),
              ),
            ),
            // The browser holds back a number outside the range and says why.
            h.form
              .class('flex items-center gap-1')
              .on('submit', SchedulesMessage.SubmittedCheckinMinutes({ config }))
              .children(
                h.input
                  .attrs({
                    type: 'number',
                    min: '5',
                    max: '10080',
                    step: '1',
                    required: '',
                    placeholder: 'Minutes',
                    'aria-label': 'Custom interval in minutes',
                  })
                  .value(minutes)
                  .class(inputClass('h-7 min-w-0 flex-1 font-mono text-xs md:h-7'))
                  .on('input', ({ value }) => SchedulesMessage.TypedCheckinMinutes({ value })),
                h.button
                  .attrs({ type: 'submit' })
                  .disabled(busy)
                  .class(buttonClass({ variant: 'secondary', size: 'xs' }))
                  .children('Set'),
              ),
          ),
          h.div.class('space-y-1.5').children(
            h.span.class('text-xs text-muted-foreground').children('Days'),
            h.div.class('flex items-center gap-1').children(
              ALL_WEEKDAYS.map(day => {
                const active = config.days.includes(day.id)
                const nextDays = active
                  ? config.days.filter(d => d !== day.id)
                  : [...config.days, day.id]
                return h.button
                  .key(day.id)
                  .attrs({
                    type: 'button',
                    'aria-label': day.name,
                    'aria-pressed': active ? 'true' : 'false',
                  })
                  .disabled(busy || (active && nextDays.length === 0))
                  .class(
                    cn(
                      'grid size-7 place-items-center rounded-full text-xs font-medium transition-colors',
                      active
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-secondary text-muted-foreground hover:text-foreground',
                    ),
                  )
                  .on(
                    'click',
                    SchedulesMessage.RunAction({
                      action: { kind: 'setCheckin', config: { ...config, days: nextDays } },
                    }),
                  )
                  .children(day.short)
              }),
            ),
          ),
          h.div.class('space-y-1.5').children(
            h.span.class('text-xs text-muted-foreground').children('Active hours'),
            h.div.class('flex items-center gap-2').children(
              Select(h, {
                key: 'checkin-start',
                props: {
                  items: HOUR_OPTIONS.slice(0, 24),
                  value: String(config.startHour),
                  disabled: busy,
                  ariaLabel: 'Start hour',
                  size: 'sm',
                  triggerClassName: 'h-7 flex-1 text-xs font-mono',
                },
                onEmit: {
                  Changed: ({ value }) => {
                    const nextStart = Number(value)
                    if (!Number.isFinite(nextStart)) return undefined
                    return SchedulesMessage.RunAction({
                      action: {
                        kind: 'setCheckin',
                        config: {
                          ...config,
                          startHour: nextStart,
                          endHour: Math.max(nextStart + 1, config.endHour),
                        },
                      },
                    })
                  },
                },
              }),
              h.span.class('text-xs text-muted-foreground').children('–'),
              Select(h, {
                key: 'checkin-end',
                props: {
                  items: HOUR_OPTIONS.slice(1),
                  value: String(config.endHour),
                  disabled: busy,
                  ariaLabel: 'End hour',
                  size: 'sm',
                  triggerClassName: 'h-7 flex-1 text-xs font-mono',
                },
                onEmit: {
                  Changed: ({ value }) => {
                    const nextEnd = Number(value)
                    if (!Number.isFinite(nextEnd)) return undefined
                    return SchedulesMessage.RunAction({
                      action: {
                        kind: 'setCheckin',
                        config: {
                          ...config,
                          startHour: Math.min(config.startHour, nextEnd - 1),
                          endHour: nextEnd,
                        },
                      },
                    })
                  },
                },
              }),
            ),
          ),
          h.div.class('flex items-center justify-between gap-2 pt-1').children(
            h.span.class('text-xs text-muted-foreground').children('Check Discord inbox'),
            Switch(h, {
              key: 'checkin-discord',
              props: {
                checked: config.discordInbox,
                disabled: busy,
                ariaLabel: 'Check Discord inbox during check-ins',
              },
              onEmit: {
                CheckedChanged: ({ checked }) =>
                  SchedulesMessage.RunAction({
                    action: {
                      kind: 'setCheckin',
                      config: { ...config, discordInbox: checked },
                    },
                  }),
              },
            }),
          ),
        ),
  )
}

function renderScheduleRow(
  h: Html.H<typeof SchedulesMessage.Type>,
  item: ScheduleItem,
  busy: boolean,
) {
  return h.li
    .key(item.id)
    .class('flex items-start justify-between gap-2 py-2')
    .children(
      h.button
        .attrs({ type: 'button' })
        .class('min-w-0 flex-1 text-left')
        .on('click', SchedulesMessage.SelectedEvent({ id: item.id }))
        .children(
          h.p.class('truncate text-xs font-medium text-foreground').children(item.text),
          h.p
            .class('mt-0.5 flex items-center gap-1 font-mono text-[11px] text-muted-foreground')
            .children(
              item.kind === 'cron'
                ? RepeatIcon(h, { className: 'size-3 shrink-0' })
                : ClockIcon(h, { className: 'size-3 shrink-0' }),
              h.span.class('truncate').children(item.when),
            ),
        ),
      ConfirmDialog(h, {
        key: `rm-sched-${item.id}`,
        props: {
          title: 'Delete scheduled job?',
          detail: item.text,
          confirmLabel: 'Delete',
          triggerAriaLabel: `Delete ${item.text}`,
          triggerVariant: 'ghost',
          triggerSize: 'icon-xs',
          icon: 'trash-2',
          tooltip: 'Delete job',
          disabled: busy,
          triggerClassName: 'text-muted-foreground hover:bg-destructive/10 hover:text-destructive',
        },
        onEmit: {
          Confirmed: () =>
            SchedulesMessage.RunAction({ action: { kind: 'removeSchedule', id: item.id } }),
        },
      }),
    )
}

function renderWatchRow(
  h: Html.H<typeof SchedulesMessage.Type>,
  item: WatchItem,
  timezone: string,
  busy: boolean,
) {
  return h.li
    .key(item.id)
    .class('flex items-start justify-between gap-2 py-2')
    .children(
      h.button
        .attrs({ type: 'button' })
        .class('min-w-0 flex-1 cursor-pointer text-left')
        .on('click', SchedulesMessage.SelectedWatch({ id: item.id }))
        .children(
          h.span
            .class('flex items-center gap-1.5 text-xs font-medium text-foreground')
            .children(
              EyeIcon(h, { className: 'size-3 shrink-0 text-muted-foreground' }),
              h.span.class('truncate').children(item.text),
            ),
          item.until !== null
            ? h.span
                .class('mt-0.5 block font-mono text-[11px] text-muted-foreground')
                .children(`Until ${formatTimestamp(item.until, timezone)}`)
            : null,
        ),
      ConfirmDialog(h, {
        key: `rm-watch-${item.id}`,
        props: {
          title: 'Remove watch?',
          detail: item.text,
          confirmLabel: 'Remove',
          triggerAriaLabel: `Remove watch ${item.text}`,
          triggerVariant: 'ghost',
          triggerSize: 'icon-xs',
          icon: 'trash-2',
          tooltip: 'Remove watch',
          disabled: busy,
          triggerClassName: 'text-muted-foreground hover:bg-destructive/10 hover:text-destructive',
        },
        onEmit: {
          Confirmed: () =>
            SchedulesMessage.RunAction({ action: { kind: 'removeWatch', id: item.id } }),
        },
      }),
    )
}

function renderWatchDetailDialog(
  h: Html.H<typeof SchedulesMessage.Type>,
  watches: ReadonlyArray<WatchItem>,
  selectedId: string | null,
  timezone: string,
  busy: boolean,
) {
  const watch = watches.find(item => item.id === selectedId) ?? null
  const close = SchedulesMessage.SelectedWatch({ id: null })
  return Dialog(h, {
    props: { open: watch !== null },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => close,
      Settled: () => undefined,
    },
    view: dialog =>
      dialog.portal(h.div)?.children(
        dialog.backdrop(h.div)?.class(dialogBackdropClass) ?? null,
        dialog
          .viewport(h.div)
          .class(dialogViewportClass)
          .children(
            dialog
              .popup(h.div)
              .class(`${dialogPopupClass} sm:max-w-md`)
              .children(
                watch !== null
                  ? h.div.class('contents').children(
                      h.div
                        .class(dialogHeaderClass)
                        .children(dialog.title(h.h2).class(dialogTitleClass).children('Watch')),
                      h.div
                        .class('space-y-2 text-sm')
                        .children(
                          h.p
                            .class('text-foreground whitespace-pre-wrap [overflow-wrap:anywhere]')
                            .children(watch.text),
                          watch.until !== null
                            ? h.p
                                .class('font-mono text-xs text-muted-foreground')
                                .children(`Until ${formatTimestamp(watch.until, timezone)}`)
                            : null,
                        ),
                      h.div.class(`${dialogFooterClass} mt-4`).children(
                        h.button
                          .attrs({ type: 'button' })
                          .class(buttonClass({ variant: 'ghost' }))
                          .on('click', close)
                          .children('Close'),
                        h.button
                          .attrs({ type: 'button' })
                          .disabled(busy)
                          .class(buttonClass({ variant: 'destructive' }))
                          .on(
                            'click',
                            SchedulesMessage.RunAction({
                              action: { kind: 'removeWatch', id: watch.id },
                            }),
                          )
                          .children('Delete'),
                      ),
                    )
                  : null,
              ),
          ),
      ) ?? h.text(''),
  })
}

function renderScheduleDetailDialog(
  h: Html.H<typeof SchedulesMessage.Type>,
  schedule: ScheduleItem | null,
  busy: boolean,
) {
  return Dialog(h, {
    props: { open: schedule !== null },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => SchedulesMessage.SelectedEvent({ id: null }),
      Settled: () => undefined,
    },
    view: dialog =>
      dialog.portal(h.div)?.children(
        dialog.backdrop(h.div)?.class(dialogBackdropClass) ?? null,
        dialog
          .viewport(h.div)
          .class(dialogViewportClass)
          .children(
            dialog
              .popup(h.div)
              .class(`${dialogPopupClass} sm:max-w-md`)
              .children(
                schedule !== null
                  ? h.div.class('contents').children(
                      h.div.class(dialogHeaderClass).children(
                        dialog
                          .title(h.h2)
                          .class(dialogTitleClass)
                          .children(schedule.kind === 'cron' ? 'Recurring job' : 'Scheduled job'),
                      ),
                      h.div
                        .class('space-y-2 text-sm')
                        .children(
                          h.p
                            .class('text-foreground whitespace-pre-wrap [overflow-wrap:anywhere]')
                            .children(schedule.text),
                          h.p
                            .class('font-mono text-xs text-muted-foreground')
                            .children(schedule.when),
                        ),
                      h.div.class(`${dialogFooterClass} mt-4`).children(
                        h.button
                          .attrs({ type: 'button' })
                          .class(buttonClass({ variant: 'ghost' }))
                          .on('click', SchedulesMessage.SelectedEvent({ id: null }))
                          .children('Close'),
                        h.button
                          .attrs({ type: 'button' })
                          .disabled(busy)
                          .class(buttonClass({ variant: 'destructive' }))
                          .on(
                            'click',
                            SchedulesMessage.RunAction({
                              action: { kind: 'removeSchedule', id: schedule.id },
                            }),
                          )
                          .children('Delete'),
                      ),
                    )
                  : null,
              ),
          ),
      ) ?? h.text(''),
  })
}

function renderAddScheduleDialog(
  h: Html.H<typeof SchedulesMessage.Type>,
  model: {
    readonly addScheduleOpen: boolean
    readonly addScheduleKind: ScheduleKind
    readonly addScheduleText: string
    readonly addScheduleWhen: string
    readonly addScheduleTimezone: string
    readonly addScheduleError: string | null
    readonly busy: boolean
  },
) {
  return Dialog(h, {
    props: { open: model.addScheduleOpen },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => SchedulesMessage.ClosedAddSchedule(),
      Settled: () => undefined,
    },
    view: dialog =>
      dialog.portal(h.div)?.children(
        dialog.backdrop(h.div)?.class(dialogBackdropClass) ?? null,
        dialog
          .viewport(h.div)
          .class(dialogViewportClass)
          .children(
            dialog
              .popup(h.div)
              .class(`${dialogPopupClass} sm:max-w-md`)
              .children(
                h.div
                  .class(dialogHeaderClass)
                  .children(
                    dialog.title(h.h2).class(dialogTitleClass).children('New scheduled job'),
                  ),
                h.form
                  .class('space-y-1')
                  .on('submit', SchedulesMessage.SubmittedAddSchedule())
                  .children(
                    FieldRow(
                      h,
                      { labelId: 'sched-kind-label', label: 'Type' },
                      h.div
                        .attrs({ role: 'group', 'aria-labelledby': 'sched-kind-label' })
                        .class(
                          'inline-flex h-7 items-center gap-0.5 rounded-[8px] bg-secondary p-0.5',
                        )
                        .children(
                          (['at', 'cron'] as const).map(k =>
                            h.button
                              .key(k)
                              .attrs({
                                type: 'button',
                                'aria-pressed': model.addScheduleKind === k ? 'true' : 'false',
                              })
                              .class(
                                cn(
                                  'h-full rounded-[6px] px-2.5 text-[12px] font-medium transition-colors',
                                  model.addScheduleKind === k
                                    ? 'bg-card text-foreground shadow-[var(--shadow-card)]'
                                    : 'text-muted-foreground hover:text-foreground',
                                ),
                              )
                              .on('click', SchedulesMessage.SetAddScheduleKind({ kind: k }))
                              .children(k === 'at' ? 'One-time' : 'Recurring (cron)'),
                          ),
                        ),
                    ),
                    FieldRow(
                      h,
                      { id: 'sched-text', label: 'Task' },
                      h.textarea
                        .attrs({
                          id: 'sched-text',
                          rows: '3',
                          placeholder: 'What should Blob-1 do?',
                        })
                        .value(model.addScheduleText)
                        .class(textareaClass())
                        .on('input', ({ value }) =>
                          SchedulesMessage.SetAddScheduleField({ field: 'text', value }),
                        ),
                    ),
                    FieldRow(
                      h,
                      {
                        id: 'sched-when',
                        label: model.addScheduleKind === 'cron' ? 'Cron' : 'When',
                      },
                      h.div.class('flex flex-col gap-1.5').children(
                        h.input
                          .attrs({
                            id: 'sched-when',
                            type: model.addScheduleKind === 'at' ? 'datetime-local' : 'text',
                            placeholder:
                              model.addScheduleKind === 'cron' ? '0 9 * * *' : '2026-12-20T09:00',
                          })
                          .value(model.addScheduleWhen)
                          .class(inputClass('font-mono'))
                          .on('input', ({ value }) =>
                            SchedulesMessage.SetAddScheduleField({ field: 'when', value }),
                          ),
                        model.addScheduleKind === 'cron'
                          ? h.div.class('flex flex-wrap gap-1').children(
                              CRON_PRESETS.map(preset =>
                                h.button
                                  .key(preset.cron)
                                  .attrs({ type: 'button' })
                                  .class(buttonClass({ variant: 'secondary', size: 'xs' }))
                                  .on(
                                    'click',
                                    SchedulesMessage.SetAddScheduleField({
                                      field: 'when',
                                      value: preset.cron,
                                    }),
                                  )
                                  .children(preset.label),
                              ),
                            )
                          : null,
                      ),
                    ),
                    FieldRow(
                      h,
                      { labelId: 'sched-tz-label', label: 'Timezone' },
                      Picker(h, {
                        key: 'add-sched-tz',
                        props: {
                          items: TIMEZONE_ITEMS,
                          value: model.addScheduleTimezone,
                          ariaLabelledby: 'sched-tz-label',
                        },
                        onEmit: {
                          Changed: ({ value }) =>
                            value
                              ? SchedulesMessage.SetAddScheduleField({ field: 'timezone', value })
                              : undefined,
                        },
                      }),
                    ),
                    model.addScheduleError ? FieldError(h, model.addScheduleError) : null,
                    h.div.class(`${dialogFooterClass} mt-4`).children(
                      h.button
                        .attrs({ type: 'button' })
                        .class(buttonClass({ variant: 'ghost' }))
                        .on('click', SchedulesMessage.ClosedAddSchedule())
                        .children('Cancel'),
                      h.button
                        .attrs({ type: 'submit' })
                        .disabled(
                          model.busy ||
                            !model.addScheduleText.trim() ||
                            !model.addScheduleWhen.trim(),
                        )
                        .class(buttonClass())
                        .children('Create'),
                    ),
                  ),
              ),
          ),
      ) ?? h.text(''),
  })
}

function renderAddWatchDialog(
  h: Html.H<typeof SchedulesMessage.Type>,
  model: {
    readonly addWatchOpen: boolean
    readonly addWatchText: string
    readonly addWatchUntil: string
    readonly busy: boolean
  },
) {
  return Dialog(h, {
    props: { open: model.addWatchOpen },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => SchedulesMessage.ClosedAddWatch(),
      Settled: () => undefined,
    },
    view: dialog =>
      dialog.portal(h.div)?.children(
        dialog.backdrop(h.div)?.class(dialogBackdropClass) ?? null,
        dialog
          .viewport(h.div)
          .class(dialogViewportClass)
          .children(
            dialog
              .popup(h.div)
              .class(`${dialogPopupClass} sm:max-w-md`)
              .children(
                h.div
                  .class(dialogHeaderClass)
                  .children(dialog.title(h.h2).class(dialogTitleClass).children('New watch')),
                h.form
                  .class('space-y-1')
                  .on('submit', SchedulesMessage.SubmittedAddWatch())
                  .children(
                    FieldRow(
                      h,
                      { id: 'watch-text', label: 'Condition' },
                      h.textarea
                        .attrs({
                          id: 'watch-text',
                          rows: '3',
                          placeholder: 'What should Blob-1 keep an eye on?',
                        })
                        .value(model.addWatchText)
                        .class(textareaClass())
                        .on('input', ({ value }) =>
                          SchedulesMessage.SetAddWatchField({ field: 'text', value }),
                        ),
                    ),
                    FieldRow(
                      h,
                      { id: 'watch-until', label: 'Until' },
                      h.input
                        .attrs({ id: 'watch-until', type: 'datetime-local' })
                        .value(model.addWatchUntil)
                        .class(inputClass('font-mono'))
                        .on('input', ({ value }) =>
                          SchedulesMessage.SetAddWatchField({ field: 'until', value }),
                        ),
                    ),
                    h.div.class(`${dialogFooterClass} mt-4`).children(
                      h.button
                        .attrs({ type: 'button' })
                        .class(buttonClass({ variant: 'ghost' }))
                        .on('click', SchedulesMessage.ClosedAddWatch())
                        .children('Cancel'),
                      h.button
                        .attrs({ type: 'submit' })
                        .disabled(model.busy || !model.addWatchText.trim())
                        .class(buttonClass())
                        .children('Add watch'),
                    ),
                  ),
              ),
          ),
      ) ?? h.text(''),
  })
}
