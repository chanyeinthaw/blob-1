import type {
  CheckinConfig,
  ScheduleItem,
  ScheduleKind,
  ScheduleState,
  WatchItem,
  Weekday,
} from '@blob-1/contracts'
import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { Link } from '@tanstack/react-router'
import { MachineState } from '@typeonce/effect-machine-react'
import { AsyncResult } from 'effect/reactivity'
import { ChevronLeft, ChevronRight, Clock, Eye, Globe, Plus, Repeat, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { ConfirmDialog } from '~/components/ConfirmDialog'
import {
  EmptyLine,
  FieldError,
  FieldRow,
  focusRingClassName,
  PageError,
  panelClassName,
} from '~/components/layout/Page'
import { Picker } from '~/components/Picker'
import { Button } from '~/components/ui/button'
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxSearch,
  ComboboxTrigger,
} from '~/components/ui/combobox'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '~/components/ui/dialog'
import { Input } from '~/components/ui/input'
import { Slider } from '~/components/ui/slider'
import { Switch } from '~/components/ui/switch'
import { Textarea } from '~/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '~/components/ui/toggle-group'
import { MachineAtoms } from '~/lib/runtime'
import { createPersistentMachineContext } from '~/lib/shellMachines'
import { matchCached, useChangeRefresh } from '~/lib/useBackgroundRefresh'
import { cn } from '~/lib/utils'

import { MonthCalendar, WeekCalendar } from './CalendarGrid'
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
import { SchedulesEvents, type SchedulesInput, SchedulesMachine } from './schedulesMachine'
import { occurrencesAtomFor, schedulesPageAtom } from './schedulesState'

const SchedulesOwner = createPersistentMachineContext(
  'schedules',
  ({ input }: { readonly input: SchedulesInput }) => MachineAtoms.make(SchedulesMachine, input),
)

const toggleItemClassName =
  'h-full rounded-full px-3 text-muted-foreground hover:bg-transparent hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm'

type CalendarView = 'week' | 'month'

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

function formatHour(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`
}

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

function listTimezones(): ReadonlyArray<string> {
  const zones = Intl.supportedValuesOf('timeZone')
  return zones.includes('UTC') ? zones : ['UTC', ...zones]
}

function buildVisibleGrid(
  view: CalendarView,
  anchor: { readonly year: number; readonly month: number; readonly day: number },
  todayKey: string,
) {
  const cells =
    view === 'week' ? buildWeekCells(anchor, todayKey) : buildMonthCells(anchor, todayKey)
  const title = view === 'week' ? formatWeekTitle(cells) : formatMonthTitle(anchor)
  return { cells, title }
}

function applyPreviewHours(
  checkin: CheckinConfig | null,
  previewHours: readonly [number, number] | null,
): CheckinConfig | null {
  if (checkin === null || previewHours === null) return checkin
  return { ...checkin, startHour: previewHours[0], endHour: previewHours[1] }
}

export function SchedulesPage() {
  const result = useAtomValue(schedulesPageAtom)
  const retry = useAtomRefresh(schedulesPageAtom)
  return matchCached(result, {
    onInitial: () => (
      <div className={cn(panelClassName, 'items-center justify-center p-6')}>
        <EmptyLine>Loading…</EmptyLine>
      </div>
    ),
    onFailure: failure => (
      <div className={cn(panelClassName, 'items-center justify-center p-6')}>
        <PageError cause={failure.cause} onRetry={retry} />
      </div>
    ),
    onSuccess: value => (
      <SchedulesOwner.Provider input={value}>
        <SchedulesHost />
      </SchedulesOwner.Provider>
    ),
  })
}

function SchedulesHost() {
  const machine = SchedulesOwner.useMachine()
  const send = useAtomSet(machine.send)
  const refresh = useCallback(() => send(SchedulesEvents.Refresh()), [send])

  useEffect(() => {
    refresh()
  }, [refresh])
  useChangeRefresh('schedule', refresh)

  return (
    <MachineState machine={machine} path="">
      {({ value, states }) => (
        <SchedulesWorkspace
          data={value.data}
          mutationSeq={value.mutationSeq}
          busy={states.Action.state.path !== 'Action.Idle'}
        />
      )}
    </MachineState>
  )
}

interface SchedulesWorkspaceProps {
  readonly data: ScheduleState
  readonly mutationSeq: number
  readonly busy: boolean
}

function SchedulesWorkspace(props: SchedulesWorkspaceProps) {
  const { data, busy, mutationSeq } = props
  const machine = SchedulesOwner.useMachine()
  const send = useAtomSet(machine.send)
  const [nowSeconds, setNowSeconds] = useState(() => Math.floor(Date.now() / 1000))
  const [view, setView] = useState<CalendarView>('week')
  const [previewHours, setPreviewHours] = useState<readonly [number, number] | null>(null)
  const [anchor, setAnchor] = useState(() => {
    const initial = toZonedDate(Math.floor(Date.now() / 1000), data.timezone)
    return { year: initial.year, month: initial.month, day: initial.day }
  })
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [addScheduleOpen, setAddScheduleOpen] = useState(false)
  const [prefillWhen, setPrefillWhen] = useState<string | null>(null)
  const [addWatchOpen, setAddWatchOpen] = useState(false)

  const today = toZonedDate(nowSeconds, data.timezone)
  const { cells, title } = buildVisibleGrid(view, anchor, today.key)
  const range = cellsUtcRange(cells)
  const occAtom = occurrencesAtomFor(`${range.start}:${range.end}`)
  const occResult = useAtomValue(occAtom)
  const refreshOccurrences = useAtomRefresh(occAtom)
  const occurrences = AsyncResult.getOrElse(occResult, () => ({
    occurrences: [],
    nextCursor: null,
  })).occurrences

  useEffect(() => {
    if (mutationSeq > 0) refreshOccurrences()
  }, [mutationSeq, refreshOccurrences])
  useChangeRefresh('schedule', refreshOccurrences)

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowSeconds(Math.floor(Date.now() / 1000))
    }, 60_000)
    return () => window.clearInterval(timer)
  }, [])

  const selectedSchedule = data.schedules.find(item => item.id === selectedId) ?? null
  const liveCheckin = applyPreviewHours(data.checkin, previewHours)

  return (
    <div className={cn(panelClassName, 'flex-col overflow-hidden md:flex-row')}>
      <div className="flex h-[46dvh] min-h-[300px] max-h-[420px] min-w-0 flex-col md:h-auto md:max-h-none md:min-h-0 md:flex-1">
        <CalendarToolbar
          title={title}
          timezone={data.timezone}
          view={view}
          busy={busy}
          onToday={() => setAnchor({ year: today.year, month: today.month, day: today.day })}
          onPrev={() => setAnchor(view === 'week' ? addDays(anchor, -7) : addMonths(anchor, -1))}
          onNext={() => setAnchor(view === 'week' ? addDays(anchor, 7) : addMonths(anchor, 1))}
          onChangeView={setView}
          onChangeTimezone={timezone => send(SchedulesEvents.SetTimezone({ timezone }))}
          onNew={() => {
            setPrefillWhen(null)
            setAddScheduleOpen(true)
          }}
        />
        {view === 'week' ? (
          <WeekCalendar
            cells={cells}
            schedules={data.schedules}
            occurrences={occurrences}
            checkin={liveCheckin}
            timezone={data.timezone}
            nowSeconds={nowSeconds}
            onSelectSlot={when => {
              setPrefillWhen(when)
              setAddScheduleOpen(true)
            }}
            onSelectEvent={setSelectedId}
          />
        ) : (
          <MonthCalendar
            cells={cells}
            schedules={data.schedules}
            occurrences={occurrences}
            checkin={liveCheckin}
            timezone={data.timezone}
            onSelectSlot={when => {
              setPrefillWhen(when)
              setAddScheduleOpen(true)
            }}
            onSelectEvent={setSelectedId}
          />
        )}
      </div>

      <aside className="flex shrink-0 flex-col divide-y divide-border/80 border-t border-border/80 md:w-80 md:overflow-y-auto md:border-t-0 md:border-l">
        <SidebarCheckins
          config={data.checkin}
          previewHours={previewHours}
          onPreviewHours={setPreviewHours}
          timezone={data.timezone}
          nextCheckin={data.nextCheckin}
          disabled={busy}
          onSave={config => send(SchedulesEvents.SetCheckin({ config }))}
          onClear={() => send(SchedulesEvents.ClearCheckin())}
        />

        <div className="p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Scheduled jobs</h2>
            <Button
              size="xs"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setPrefillWhen(null)
                setAddScheduleOpen(true)
              }}
            >
              <Plus data-icon="inline-start" className="size-3" />
              Add
            </Button>
          </div>
          {data.schedules.length === 0 ? (
            <p className="py-1.5 text-xs text-muted-foreground">No scheduled jobs.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border/60">
              {data.schedules.map(item => (
                <SidebarScheduleRow
                  key={item.id}
                  item={item}
                  disabled={busy}
                  onSelect={() => setSelectedId(item.id)}
                  onRemove={() => send(SchedulesEvents.RemoveSchedule({ id: item.id }))}
                />
              ))}
            </ul>
          )}
        </div>

        <div className="p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Watches</h2>
            <Button
              size="xs"
              variant="secondary"
              disabled={busy}
              onClick={() => setAddWatchOpen(true)}
            >
              <Plus data-icon="inline-start" className="size-3" />
              Add
            </Button>
          </div>
          {data.watches.length === 0 ? (
            <p className="py-1.5 text-xs text-muted-foreground">Nothing being watched.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border/60">
              {data.watches.map(item => (
                <SidebarWatchRow
                  key={item.id}
                  item={item}
                  timezone={data.timezone}
                  disabled={busy}
                  onRemove={() => send(SchedulesEvents.RemoveWatch({ id: item.id }))}
                />
              ))}
            </ul>
          )}
        </div>
      </aside>

      <ScheduleDetailDialog
        schedule={selectedSchedule}
        busy={busy}
        onClose={() => setSelectedId(null)}
        onRemove={id => {
          send(SchedulesEvents.RemoveSchedule({ id }))
          setSelectedId(null)
        }}
      />

      <ScheduleAddDialog
        key={`${String(addScheduleOpen)}:${prefillWhen ?? ''}`}
        open={addScheduleOpen}
        prefillWhen={prefillWhen}
        defaultTimezone={data.timezone}
        busy={busy}
        onClose={() => setAddScheduleOpen(false)}
        onAdd={payload => {
          send(SchedulesEvents.AddSchedule({ payload }))
          setAddScheduleOpen(false)
        }}
      />

      <WatchAddDialog
        key={String(addWatchOpen)}
        open={addWatchOpen}
        busy={busy}
        onClose={() => setAddWatchOpen(false)}
        onAdd={payload => {
          send(SchedulesEvents.AddWatch({ payload }))
          setAddWatchOpen(false)
        }}
      />
    </div>
  )
}

interface CalendarToolbarProps {
  readonly title: string
  readonly timezone: string
  readonly view: CalendarView
  readonly busy: boolean
  readonly onToday: () => void
  readonly onPrev: () => void
  readonly onNext: () => void
  readonly onChangeView: (view: CalendarView) => void
  readonly onChangeTimezone: (tz: string) => void
  readonly onNew: () => void
}

function CalendarToolbar(props: CalendarToolbarProps) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/80 px-4 py-2.5">
      <Link
        to="/settings/chat"
        aria-label="Back to chat"
        className={cn(
          '-ml-1.5 grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:hidden',
          focusRingClassName,
        )}
      >
        <ChevronLeft className="size-4" />
      </Link>
      <Button size="sm" variant="secondary" onClick={props.onToday}>
        Today
      </Button>
      <div className="flex items-center">
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={props.view === 'week' ? 'Previous week' : 'Previous month'}
          onClick={props.onPrev}
        >
          <ChevronLeft />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={props.view === 'week' ? 'Next week' : 'Next month'}
          onClick={props.onNext}
        >
          <ChevronRight />
        </Button>
      </div>
      <h1 className="mr-auto text-base font-semibold tracking-tight sm:text-lg">{props.title}</h1>
      <TimezoneCombobox timezone={props.timezone} onSelect={props.onChangeTimezone} />
      <ToggleGroup
        aria-label="Calendar view"
        spacing={1}
        value={[props.view]}
        onValueChange={values => {
          const next = values[0]
          if ((next === 'week' || next === 'month') && next !== props.view) {
            props.onChangeView(next)
          }
        }}
        className="h-9 rounded-full bg-muted p-[3px] md:h-8"
      >
        <ToggleGroupItem value="week" className={toggleItemClassName}>
          Week
        </ToggleGroupItem>
        <ToggleGroupItem value="month" className={toggleItemClassName}>
          Month
        </ToggleGroupItem>
      </ToggleGroup>
      <Button size="sm" disabled={props.busy} onClick={props.onNew}>
        <Plus data-icon="inline-start" className="size-3.5" />
        New
      </Button>
    </div>
  )
}

interface TimezoneComboboxProps {
  readonly timezone: string
  readonly onSelect: (tz: string) => void
}

function TimezoneCombobox(props: TimezoneComboboxProps) {
  const zones = useMemo(() => listTimezones(), [])
  return (
    <Combobox
      items={zones}
      value={props.timezone}
      onValueChange={(next: string | null) => {
        if (next !== null && next !== props.timezone) props.onSelect(next)
      }}
    >
      <ComboboxTrigger
        render={
          <Button
            size="xs"
            variant="ghost"
            aria-label={`Change timezone (${props.timezone})`}
            className="text-muted-foreground hover:text-foreground"
          />
        }
      >
        <Globe data-icon="inline-start" className="size-3.5" />
        <span className="max-w-36 truncate">{props.timezone}</span>
      </ComboboxTrigger>
      <ComboboxContent align="end" className="w-64 min-w-64">
        <ComboboxSearch placeholder="Search timezone…" />
        <ComboboxEmpty>No matches</ComboboxEmpty>
        <ComboboxList>
          {(tz: string) => (
            <ComboboxItem key={tz} value={tz}>
              <span className="truncate">{tz}</span>
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  )
}

interface SidebarCheckinsProps {
  readonly config: CheckinConfig | null
  readonly previewHours: readonly [number, number] | null
  readonly onPreviewHours: (hours: readonly [number, number] | null) => void
  readonly timezone: string
  readonly nextCheckin: number | null
  readonly disabled: boolean
  readonly onSave: (cfg: CheckinConfig) => void
  readonly onClear: () => void
}

function SidebarCheckins(props: SidebarCheckinsProps) {
  const { config } = props
  const activeHours: readonly [number, number] = props.previewHours ?? [
    config?.startHour ?? 9,
    config?.endHour ?? 22,
  ]

  const toggleDay = (day: Weekday) => {
    if (!config) return
    const exists = config.days.includes(day)
    const nextDays = exists ? config.days.filter(d => d !== day) : [...config.days, day]
    if (nextDays.length === 0) return
    props.onSave({ ...config, days: nextDays })
  }

  return (
    <div className="p-4">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold">Check-ins</h2>
          {config === null ? null : (
            <span aria-hidden="true" className="size-2 rounded-full bg-ok" />
          )}
        </div>
        <Switch
          aria-label="Enable check-ins"
          disabled={props.disabled}
          checked={config !== null}
          onCheckedChange={checked => (checked ? props.onSave(DEFAULT_CHECKIN) : props.onClear())}
        />
      </div>
      {config === null ? (
        <p className="py-1 text-xs text-muted-foreground">Check-ins are off.</p>
      ) : (
        <div className="space-y-3">
          {props.nextCheckin !== null ? (
            <p className="text-xs text-muted-foreground">
              Next: {formatTimestamp(props.nextCheckin, props.timezone)}
            </p>
          ) : null}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Every</span>
              <span className="font-mono text-foreground">{formatInterval(config.every)}</span>
            </div>
            <div className="flex flex-wrap gap-1">
              {INTERVAL_PRESETS.map(preset => (
                <Button
                  key={preset.seconds}
                  type="button"
                  size="xs"
                  variant={config.every === preset.seconds ? 'default' : 'secondary'}
                  disabled={props.disabled}
                  onClick={() => props.onSave({ ...config, every: preset.seconds })}
                >
                  {preset.label}
                </Button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="text-xs text-muted-foreground">Days</span>
            <div className="grid grid-cols-7 gap-1">
              {ALL_WEEKDAYS.map(day => {
                const active = config.days.includes(day.id)
                return (
                  <button
                    key={day.id}
                    type="button"
                    aria-label={day.name}
                    aria-pressed={active}
                    disabled={props.disabled}
                    onClick={() => toggleDay(day.id)}
                    className={cn(
                      'grid h-7 place-items-center rounded-md text-xs font-medium transition-colors',
                      focusRingClassName,
                      active
                        ? 'bg-foreground text-background'
                        : 'bg-muted text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {day.short}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Active hours</span>
              <span className="font-mono text-foreground">
                {formatHour(activeHours[0])} – {formatHour(activeHours[1])}
              </span>
            </div>
            <Slider
              min={0}
              max={24}
              step={1}
              value={[activeHours[0], activeHours[1]]}
              disabled={props.disabled}
              onValueChange={values => {
                if (Array.isArray(values) && values.length === 2) {
                  const a = values[0]
                  const b = values[1]
                  if (a !== undefined && b !== undefined && a < b) {
                    props.onPreviewHours([a, b])
                  }
                }
              }}
              onValueCommitted={values => {
                props.onPreviewHours(null)
                if (Array.isArray(values) && values.length === 2) {
                  const a = values[0]
                  const b = values[1]
                  if (a !== undefined && b !== undefined && a < b) {
                    props.onSave({ ...config, startHour: a, endHour: b })
                  }
                }
              }}
            />
          </div>

          <div className="flex items-center justify-between pt-1">
            <span className="text-xs text-foreground">Extension inbox</span>
            <Switch
              aria-label="Extension inbox"
              checked={config.discordInbox}
              disabled={props.disabled}
              onCheckedChange={discordInbox => props.onSave({ ...config, discordInbox })}
            />
          </div>
        </div>
      )}
    </div>
  )
}

interface SidebarScheduleRowProps {
  readonly item: ScheduleItem
  readonly disabled: boolean
  readonly onSelect: () => void
  readonly onRemove: () => void
}

function SidebarScheduleRow(props: SidebarScheduleRowProps) {
  const { item } = props
  const meta =
    item.kind === 'cron'
      ? `${item.when} · ${formatTimestamp(item.nextDue, item.timezone)}`
      : formatTimestamp(item.nextDue, item.timezone)
  return (
    <li className="flex items-start gap-2 py-2">
      <button
        type="button"
        onClick={props.onSelect}
        className="flex min-w-0 flex-1 items-start gap-2 text-left"
      >
        <span
          aria-hidden="true"
          className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground"
        >
          {item.kind === 'cron' ? <Repeat className="size-3" /> : <Clock className="size-3" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-xs font-medium text-foreground">{item.text}</span>
          <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">{meta}</span>
        </span>
      </button>
      <ConfirmDialog
        tooltip="Remove schedule"
        trigger={
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`Remove schedule ${item.id}`}
            disabled={props.disabled}
            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
          >
            <Trash2 />
          </Button>
        }
        title="Remove scheduled job?"
        detail={item.text}
        confirmLabel="Remove"
        onConfirm={props.onRemove}
      />
    </li>
  )
}

interface SidebarWatchRowProps {
  readonly item: WatchItem
  readonly timezone: string
  readonly disabled: boolean
  readonly onRemove: () => void
}

function SidebarWatchRow(props: SidebarWatchRowProps) {
  const { item, timezone } = props
  const until = item.until === null ? null : formatTimestamp(item.until, timezone)
  return (
    <li className="flex items-start gap-2 py-2">
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <span
          aria-hidden="true"
          className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground"
        >
          <Eye className="size-3" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-xs font-medium text-foreground">{item.text}</span>
          {until === null ? null : (
            <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
              Until {until}
            </span>
          )}
        </span>
      </div>
      <ConfirmDialog
        tooltip="Remove watch"
        trigger={
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`Remove watch ${item.id}`}
            disabled={props.disabled}
            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
          >
            <Trash2 />
          </Button>
        }
        title="Remove watch?"
        detail={item.text}
        confirmLabel="Remove"
        onConfirm={props.onRemove}
      />
    </li>
  )
}

interface ScheduleDetailDialogProps {
  readonly schedule: ScheduleItem | null
  readonly busy: boolean
  readonly onClose: () => void
  readonly onRemove: (id: string) => void
}

function ScheduleDetailDialog(props: ScheduleDetailDialogProps) {
  const { schedule } = props
  return (
    <Dialog open={schedule !== null} onOpenChange={open => (!open ? props.onClose() : undefined)}>
      <DialogContent className="sm:max-w-md">
        {schedule === null ? null : (
          <>
            <DialogHeader>
              <DialogTitle>
                {schedule.kind === 'cron' ? 'Recurring job' : 'Scheduled job'}
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-2.5 text-sm">
              <p className="break-words text-foreground [overflow-wrap:anywhere]">
                {schedule.text}
              </p>
              <dl className="grid grid-cols-[88px_minmax(0,1fr)] gap-y-1.5 text-xs">
                <dt className="text-muted-foreground">Cadence</dt>
                <dd className="font-mono text-foreground">
                  {schedule.kind === 'cron' ? schedule.when : 'One-off'}
                </dd>
                <dt className="text-muted-foreground">Next run</dt>
                <dd className="text-foreground">
                  {formatTimestamp(schedule.nextDue, schedule.timezone)} ({schedule.timezone})
                </dd>
              </dl>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="destructive"
                disabled={props.busy}
                onClick={() => props.onRemove(schedule.id)}
              >
                Remove
              </Button>
              <Button type="button" variant="ghost" disabled={props.busy} onClick={props.onClose}>
                Close
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

interface ScheduleAddDialogProps {
  readonly open: boolean
  readonly prefillWhen: string | null
  readonly defaultTimezone: string
  readonly busy: boolean
  readonly onClose: () => void
  readonly onAdd: (payload: {
    readonly text: string
    readonly kind: ScheduleKind
    readonly when: string
    readonly timezone: string | null
  }) => void
}

function ScheduleAddDialog(props: ScheduleAddDialogProps) {
  const [kind, setKind] = useState<ScheduleKind>(props.prefillWhen === null ? 'cron' : 'at')
  const [when, setWhen] = useState(props.prefillWhen ?? '0 9 * * 1-5')
  const [timezone, setTimezone] = useState(props.defaultTimezone)
  const [text, setText] = useState('')
  const tzOptions = useMemo(
    () => listTimezones().map(tz => ({ value: tz, label: tz, hint: null })),
    [],
  )
  const canSubmit = !props.busy && text.trim() !== '' && when.trim() !== ''

  return (
    <Dialog open={props.open} onOpenChange={open => (!open ? props.onClose() : undefined)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add scheduled job</DialogTitle>
        </DialogHeader>
        <div className="space-y-1">
          <FieldRow labelId="schedule-kind-label" label="Type">
            <ToggleGroup
              aria-labelledby="schedule-kind-label"
              spacing={1}
              disabled={props.busy}
              value={[kind]}
              onValueChange={values => {
                const next = values[0]
                if ((next === 'at' || next === 'cron') && next !== kind) {
                  setKind(next)
                  setWhen(next === 'cron' ? '0 9 * * 1-5' : (props.prefillWhen ?? ''))
                }
              }}
              className="h-10 rounded-full bg-muted p-[3px] md:h-8"
            >
              <ToggleGroupItem value="cron" className={toggleItemClassName}>
                Recurring
              </ToggleGroupItem>
              <ToggleGroupItem value="at" className={toggleItemClassName}>
                One-off
              </ToggleGroupItem>
            </ToggleGroup>
          </FieldRow>
          <FieldRow id="schedule-when" label="When">
            {kind === 'at' ? (
              <Input
                id="schedule-when"
                type="datetime-local"
                value={when}
                disabled={props.busy}
                onChange={event => setWhen(event.target.value)}
              />
            ) : (
              <div className="space-y-2">
                <Input
                  id="schedule-when"
                  className="font-mono"
                  placeholder="0 9 * * 1-5"
                  value={when}
                  disabled={props.busy}
                  onChange={event => setWhen(event.target.value)}
                />
                <div className="flex flex-wrap gap-1.5">
                  {CRON_PRESETS.map(preset => (
                    <Button
                      key={preset.cron}
                      type="button"
                      size="xs"
                      variant={when === preset.cron ? 'default' : 'secondary'}
                      disabled={props.busy}
                      onClick={() => setWhen(preset.cron)}
                    >
                      {preset.label}
                    </Button>
                  ))}
                </div>
              </div>
            )}
          </FieldRow>
          <FieldRow id="schedule-add-tz" label="Timezone">
            <Picker
              id="schedule-add-tz"
              placeholder="Choose a timezone"
              value={timezone || props.defaultTimezone}
              disabled={props.busy}
              options={tzOptions}
              onChange={setTimezone}
            />
          </FieldRow>
          <FieldRow id="schedule-text" label="Task">
            <Textarea
              id="schedule-text"
              rows={3}
              placeholder="What should Blob-1 do?"
              value={text}
              disabled={props.busy}
              onChange={event => setText(event.target.value)}
            />
          </FieldRow>
          <DialogFooter className="mt-4">
            <Button type="button" variant="ghost" disabled={props.busy} onClick={props.onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={!canSubmit}
              onClick={() =>
                props.onAdd({
                  text: text.trim(),
                  kind,
                  when: when.trim(),
                  timezone: timezone || props.defaultTimezone || null,
                })
              }
            >
              Add
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  )
}

interface WatchAddDialogProps {
  readonly open: boolean
  readonly busy: boolean
  readonly onClose: () => void
  readonly onAdd: (payload: { readonly text: string; readonly until: string | null }) => void
}

function WatchAddDialog(props: WatchAddDialogProps) {
  const [text, setText] = useState('')
  const [until, setUntil] = useState('')
  const canSubmit = !props.busy && text.trim() !== ''

  return (
    <Dialog open={props.open} onOpenChange={open => (!open ? props.onClose() : undefined)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add watch</DialogTitle>
        </DialogHeader>
        <div className="space-y-1">
          <FieldRow id="watch-text" label="Watch">
            <Textarea
              id="watch-text"
              rows={3}
              placeholder="What should Blob-1 keep an eye on?"
              value={text}
              disabled={props.busy}
              onChange={event => setText(event.target.value)}
            />
          </FieldRow>
          <FieldRow id="watch-until" label="Until">
            <Input
              id="watch-until"
              type="datetime-local"
              value={until}
              disabled={props.busy}
              onChange={event => setUntil(event.target.value)}
            />
          </FieldRow>
          <DialogFooter className="mt-4">
            <Button type="button" variant="ghost" disabled={props.busy} onClick={props.onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={!canSubmit}
              onClick={() =>
                props.onAdd({
                  text: text.trim(),
                  until: until.trim() === '' ? null : until.trim(),
                })
              }
            >
              Add
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export { FieldError }
