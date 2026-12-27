import { type ScheduleItem, ScheduleOccurrence, ScheduleState } from '@blob-1/contracts'
import { Effect, Stream } from 'effect'
import { Mount } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { ClockIcon, RepeatIcon } from '~/components/icons'
import { cn } from '~/lib/utils'
import { type DayCell, formatSlotLocal, pad2, toZonedDate } from './calendarMath'
import { SchedulesMessage } from './schedulesMessages'

const HOURS_24 = Array.from({ length: 24 }, (_, i) => i)

const HOUR_HEIGHT = 56

const CARD_HEIGHT = 54

const MONTH_HEADERS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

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

export function renderWeekCalendar(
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

export function renderMonthCalendar(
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
