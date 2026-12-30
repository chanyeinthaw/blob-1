import { ScheduleKind } from '@blob-1/contracts'
import { Schema, Stream } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, Subscription, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { CalendarClockIcon, ChevronLeftIcon, ChevronRightIcon, PlusIcon } from '~/components/icons'
import { Framed, PageError, panelClassName } from '~/components/layout/Page'
import { SchedulesSkeleton } from '~/components/layout/Skeleton'
import { PhoneBackButton, PhoneHeader, phoneButtonClass } from '~/components/layout/Phone'
import { PanelNavigation } from '~/components/layout/PanelToolbar'
import { Picker } from '~/components/Picker'
import { buttonClass } from '~/components/ui/styles'
import {
  InvalidateQueries,
  ScheduleOccurrencesQuery,
  SchedulesQuery,
  queryErrorMessage,
  queryValue,
} from '~/lib/queries'
import { cn } from '~/lib/utils'
import {
  addDays,
  addMonths,
  buildMonthCells,
  buildWeekCells,
  cellsUtcRange,
  formatMonthTitle,
  formatWeekTitle,
  toZonedDate,
} from './calendarMath'
import { CalendarView, RunScheduleAction, SchedulesMessage } from './schedulesMessages'
import { renderMonthCalendar, renderWeekCalendar } from './calendar'
import { renderCheckinSidebar, renderScheduleRow, renderWatchRow } from './scheduleSidebar'
import {
  renderAddScheduleDialog,
  renderAddWatchDialog,
  renderScheduleDetailDialog,
  renderWatchDetailDialog,
} from './scheduleDialogs'
import { TIMEZONE_ITEMS } from './scheduleFormat'
import { AppRoute } from '~/routes'

const AnchorSchema = Schema.Struct({
  year: Schema.Int,
  month: Schema.Int,
  day: Schema.Int,
})

/** Holds the card's place under the title strip until the page has its data. */
const unloadedClassName = cn(panelClassName, 'linear-canvas md:mt-[38px] md:mr-2 md:mb-2')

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

/** Beside the calendar, and on a phone a sheet. */
function checkins(
  h: Html.H<typeof SchedulesMessage.Type>,
  open: boolean,
  content: View.Content<typeof SchedulesMessage.Type>,
) {
  return h.div
    .class(
      cn(
        'fixed inset-0 z-50 flex-col justify-end rounded-none! border-0! bg-black/25! md:contents',
        open ? 'phone-sheet flex' : 'hidden',
      ),
    )
    .children(
      h.button
        .attrs({ type: 'button', 'aria-label': 'Close check-ins' })
        .class('flex-1 md:hidden')
        .on('click', SchedulesMessage.ToggledCheckins()),
      h.div
        .class(
          'max-h-[80%] overflow-y-auto rounded-t-[32px] bg-card px-2 pt-3 pb-[max(1.5rem,env(safe-area-inset-bottom))] md:contents',
        )
        .children(content),
    )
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
    /** On a phone, where they are a sheet. */
    checkinsOpen: Schema.Boolean,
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
    checkinsOpen: false,
  }),
  subscriptions: () => [
    Subscription.make(
      'schedules-clock',
      Stream.tick('60 seconds').pipe(Stream.as(SchedulesMessage.ClockTick())),
    ),
  ],
  update: {
    ToggledCheckins: $ => $.evolve({ checkinsOpen: open => !open }),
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
      return h.div.class(unloadedClassName).children(SchedulesSkeleton(h))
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
            'flex shrink-0 flex-col gap-4 px-4 pt-1 pb-[calc(1.5rem+var(--mobile-nav-clearance))] max-md:*:rounded-[26px] max-md:*:border max-md:*:border-black/[0.08] max-md:*:bg-card md:gap-0 md:divide-y md:divide-border/80 md:border-t md:border-border/80 md:p-0 @3xl/calendar:w-80 @3xl/calendar:overflow-y-auto @3xl/calendar:border-t-0 @3xl/calendar:border-l',
          )
          .children(
            checkins(
              h,
              model.checkinsOpen,
              renderCheckinSidebar(h, data, model.busy, model.checkinMinutes),
            ),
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
      h.div.class('shrink-0').children(
        PhoneHeader(h, {
          left: PhoneBackButton(h, AppRoute.More.href(), 'Back to More'),
          middle: h.span.children('Schedules'),
          right: h.button
            .attrs({ type: 'button', 'aria-label': 'Check-ins' })
            .class(phoneButtonClass)
            .on('click', SchedulesMessage.ToggledCheckins())
            .children(CalendarClockIcon(h, { className: 'size-[21px]', strokeWidth: 2 })),
        }),
        h.div.class('hidden md:block').children(toolbar),
      ),
      content,
    )
  },
})
