import {
  CheckinConfig,
  type ScheduleItem,
  ScheduleState,
  type WatchItem,
  type Weekday,
} from '@blob-1/contracts'
import { Html } from 'effect/ui/html'
import { ClockIcon, EyeIcon, RepeatIcon } from '~/components/icons'
import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
import { Select } from '~/components/ui/Select'
import { Switch } from '~/components/ui/Switch'
import { buttonClass, inputClass } from '~/components/ui/styles'
import { cn } from '~/lib/utils'
import { pad2 } from './calendarMath'
import { SchedulesMessage } from './schedulesMessages'
import { formatTimestamp } from './scheduleFormat'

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

const DEFAULT_CHECKIN: CheckinConfig = {
  every: 1800,
  days: ['mon', 'tue', 'wed', 'thu', 'fri'],
  startHour: 9,
  endHour: 22,
}

const HOUR_OPTIONS = Array.from({ length: 25 }, (_, i) => ({
  value: String(i),
  label: `${pad2(i)}:00`,
}))

function formatInterval(seconds: number): string {
  if (seconds % 86400 === 0) return `${seconds / 86400}d`
  if (seconds % 3600 === 0) return `${seconds / 3600}h`
  return `${Math.round(seconds / 60)}m`
}

export function renderCheckinSidebar(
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
        ),
  )
}

export function renderScheduleRow(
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

export function renderWatchRow(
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
