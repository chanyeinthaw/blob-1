import { Api } from '@blob-1/client/api'
import type { RunningTask } from '@blob-1/contracts'
import { Effect, Schema, Stream } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { LineIcon } from '~/components/Icon'
import { CheckCheckIcon, CheckIcon, XIcon } from '~/components/icons'
import { EmptyState, focusRingClassName } from '~/components/layout/Page'
import { ListSkeleton } from '~/components/layout/Skeleton'
import { PhoneBackButton, PhoneHeader } from '~/components/layout/Phone'
import { TipButton } from '~/components/ui/TipButton'
import {
  InvalidateQueries,
  JobQuery,
  MachineTasksQuery,
  queryErrorMessage,
  queryValue,
  TasksQuery,
} from '~/lib/queries'
import { cn } from '~/lib/utils'
import { AppRoute } from '~/routes'

const TasksMessage = UiSchema.TaggedEnum({
  Ticked: {},
  Synced: {},
  ClickedClose: {},
  ClickedStop: { id: Schema.String },
  StopSettled: {},
  ToggledJob: { id: Schema.String },
})

export class StopTask extends Command.Service<StopTask>()('webchat/StopTask', {
  args: { id: Schema.String },
  success: TasksMessage,
  invalidates: () => [TasksQuery, MachineTasksQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      // A task that has just ended cannot be stopped, and the refreshed list says so.
      return ({ id }) =>
        api
          .request('chat.stopTask', { id })
          .pipe(Effect.ignore, Effect.as(TasksMessage.StopSettled()))
    }),
  )
}

export const TasksPanelEvents = UiSchema.TaggedEnum({ Closed: {} })

function spent(tokens: number): string {
  if (tokens < 1000) return `${tokens} tokens`
  if (tokens < 1_000_000) return `${(tokens / 1000).toFixed(1)}k tokens`
  return `${(tokens / 1_000_000).toFixed(1)}M tokens`
}

function elapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`
}

function ago(seconds: number): string {
  if (seconds < 60) return 'just now'
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`
  return `${Math.floor(seconds / 86400)}d ago`
}

const OUTCOMES = new Map([
  ['done', 'Done'],
  ['failed', 'Failed'],
  ['stopped', 'Stopped'],
])

/** The tasks running now and those that ended last, beside the chat where a thread would be. */
export const TasksPanel = Html.component({
  name: 'TasksPanel',
  model: Schema.Struct({
    now: Schema.Finite,
    receivedAt: Schema.Finite,
    stopping: Schema.NullOr(Schema.String),
    /** The command whose output shows. */
    openJob: Schema.NullOr(Schema.String),
  }),
  message: TasksMessage,
  events: TasksPanelEvents,
  queries: {
    tasks: { query: TasksQuery, args: () => ({}), onChange: () => TasksMessage.Synced() },
  },
}).make({
  init: () => ({ now: Date.now(), receivedAt: Date.now(), stopping: null, openJob: null }),
  subscriptions: () => [
    Subscription.make('tasks-tick', Stream.tick('1 second').pipe(Stream.as(TasksMessage.Ticked()))),
  ],
  update: {
    Ticked: $ =>
      $.evolve({ now: Date.now() }).run(
        InvalidateQueries.make({ keys: ['tasks'] }).pipe(Command.asNoop),
      ),
    Synced: $ => $.evolve({ receivedAt: Date.now(), now: Date.now() }),
    ClickedStop: ($, { id }) => $.evolve({ stopping: id }).run(StopTask.make({ id })),
    StopSettled: $ => $.evolve({ stopping: null }),
    ToggledJob: ($, { id }) => $.evolve({ openJob: open => (open === id ? null : id) }),
    ClickedClose: $ => $.emit(TasksPanelEvents.Closed()),
  },
  view: (h, model) => {
    const tasks = queryValue(h.queries.tasks)?.tasks
    const since = Math.max(0, Math.floor((model.now - model.receivedAt) / 1000))
    return h.aside
      .attrs({ 'aria-label': 'Tasks' })
      .class(
        'linear-canvas fixed inset-0 z-30 flex min-h-0 flex-col overflow-hidden md:static md:z-auto md:w-[280px] md:shrink-0',
      )
      .children(
        PhoneHeader(h, {
          left: PhoneBackButton(h, AppRoute.More.href(), 'Back to More'),
          middle: h.span.children('Tasks'),
        }),
        h.header
          .class(
            'hidden h-11 shrink-0 items-center justify-between border-b border-border px-3 md:flex',
          )
          .children(
            h.h2.class('text-[13px] font-semibold').children('Tasks'),
            h.button
              .attrs({ type: 'button', 'aria-label': 'Close tasks' })
              .class(
                cn('grid size-7 place-items-center rounded-md hover:bg-accent', focusRingClassName),
              )
              .on('click', TasksMessage.ClickedClose())
              .children(XIcon(h, { className: 'size-3.5 text-muted-foreground' })),
          ),
        tasks === undefined
          ? AsyncResult.isFailure(h.queries.tasks)
            ? h.p
                .class('px-3 py-3 text-xs text-muted-foreground')
                .children(queryErrorMessage(h.queries.tasks, 'Failed to load tasks'))
            : ListSkeleton(h)
          : tasks.length === 0
            ? EmptyState(h, { icon: CheckCheckIcon, text: 'No tasks yet', className: 'pb-11' })
            : h.div
                .class(
                  'min-h-0 flex-1 overflow-y-auto pb-[calc(4.5rem+env(safe-area-inset-bottom))] md:pb-0',
                )
                .children(rows(h, tasks, since, model)),
      )
  },
})

/** The same for one machine, on its page. An empty name is the server. */
export const MachineTasks = Html.component({
  name: 'MachineTasks',
  props: Schema.Struct({ machine: Schema.String }),
  model: Schema.Struct({
    now: Schema.Finite,
    receivedAt: Schema.Finite,
    stopping: Schema.NullOr(Schema.String),
    /** The command whose output shows. */
    openJob: Schema.NullOr(Schema.String),
  }),
  message: TasksMessage,
  queries: {
    tasks: {
      query: MachineTasksQuery,
      args: ({ props }) => ({ name: props.machine }),
      onChange: () => TasksMessage.Synced(),
    },
  },
}).make({
  init: () => ({ now: Date.now(), receivedAt: Date.now(), stopping: null, openJob: null }),
  subscriptions: () => [
    Subscription.make('tasks-tick', Stream.tick('1 second').pipe(Stream.as(TasksMessage.Ticked()))),
  ],
  update: {
    Ticked: $ =>
      $.evolve({ now: Date.now() }).run(
        InvalidateQueries.make({ keys: ['tasks'] }).pipe(Command.asNoop),
      ),
    Synced: $ => $.evolve({ receivedAt: Date.now(), now: Date.now() }),
    ClickedStop: ($, { id }) => $.evolve({ stopping: id }).run(StopTask.make({ id })),
    StopSettled: $ => $.evolve({ stopping: null }),
    ToggledJob: ($, { id }) => $.evolve({ openJob: open => (open === id ? null : id) }),
    ClickedClose: $ => $.model,
  },
  view: (h, model) => {
    const tasks = queryValue(h.queries.tasks)?.tasks
    if (tasks === undefined)
      return AsyncResult.isFailure(h.queries.tasks)
        ? h.p
            .class('px-3 py-3 text-xs text-muted-foreground')
            .children(queryErrorMessage(h.queries.tasks, 'Failed to load tasks'))
        : ListSkeleton(h)
    if (tasks.length === 0)
      return EmptyState(h, { icon: CheckCheckIcon, text: 'No tasks here yet', className: 'pb-11' })
    const since = Math.max(0, Math.floor((model.now - model.receivedAt) / 1000))
    return h.div.children(rows(h, tasks, since, model))
  },
})

type H = Html.H<typeof TasksMessage.Type>

/** What a command runs, and the end of what it said. */
const JobOutput = Html.component({
  name: 'JobOutput',
  props: Schema.Struct({ id: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { job: { query: JobQuery, args: ({ props }) => ({ id: props.id }) } },
}).make({
  init: () => null,
  update: {},
  view: h => {
    const job = queryValue(h.queries.job)
    if (job === undefined) return h.div
    const output = job.output.trimEnd()
    const text = 'px-3 py-2 whitespace-pre-wrap [overflow-wrap:anywhere]'
    return h.div
      .class(
        'mt-2 divide-y divide-border overflow-hidden rounded-[14px] border border-border bg-card font-mono text-[12px] leading-[1.5] md:rounded-[8px] md:text-[11px]',
      )
      .children(
        h.pre.class(cn(text, 'max-h-60 overflow-auto font-medium')).children(job.command),
        output === ''
          ? null
          : // Turned around, so that it starts at its end and stays there.
            h.div
              .class('flex max-h-60 flex-col-reverse overflow-auto')
              .children(h.pre.class(cn(text, 'text-muted-foreground')).children(output)),
      )
  },
})

function mark(h: H, { status, isJob }: typeof RunningTask.Type) {
  if (status === 'done') return CheckIcon(h, { className: 'size-3 text-emerald-600' })
  if (status === 'failed') return XIcon(h, { className: 'size-3 text-destructive' })
  if (status === 'running' && isJob)
    return LineIcon(h, 'terminal', 'size-4 text-amber-600 md:size-3.5')
  const color = status === 'running' ? 'bg-amber-600' : 'bg-input'
  return h.span.class(cn('size-[7px] rounded-full', color))
}

function stopButton(h: H, task: typeof RunningTask.Type, stopping: boolean) {
  return TipButton(h, {
    key: `stop-${task.id}`,
    props: {
      tip: 'Stop',
      ariaLabel: `Stop ${task.title || `task ${task.id}`}`,
      icon: 'square',
      variant: 'ghost',
      size: 'icon-xs',
      className: 'shrink-0',
      iconClassName: 'size-2.5 fill-current',
      disabled: stopping,
      side: 'left',
    },
    onEmit: { Clicked: () => TasksMessage.ClickedStop({ id: task.id }) },
  })
}

/** What it used and how long it took. A command has no model, so it says where it runs. */
function usageOf(task: typeof RunningTask.Type, since: number): string {
  const spentOn = task.isJob ? task.machine : spent(task.tokens)
  const outcome = OUTCOMES.get(task.status)
  const facts =
    task.status === 'running'
      ? [spentOn, elapsed(task.seconds + since), task.step]
      : outcome === undefined
        ? []
        : [outcome, spentOn, elapsed(task.seconds), ago(task.ago + since)]
  return facts.filter(Boolean).join(' · ')
}

function rows(
  h: H,
  tasks: ReadonlyArray<typeof RunningTask.Type>,
  since: number,
  { stopping, openJob }: { readonly stopping: string | null; readonly openJob: string | null },
) {
  const firstEnded = tasks.findIndex(task => task.status !== 'running')
  return tasks.flatMap((task, index) => {
    const live = task.status === 'running'
    const usage = usageOf(task, since)
    const title = task.title || `Task ${task.id}`
    const row = h.div
      .key(task.id)
      .class(cn('flex gap-2 px-4 py-3 md:px-3 md:py-2', index > 0 && 'border-t border-border/70'))
      .children(
        h.span
          .class('flex h-6 w-4 shrink-0 md:h-5 md:w-3.5 items-center justify-center')
          .children(mark(h, task)),
        h.div.class('min-w-0 flex-1').children(
          h.p
            .class(
              cn(
                'text-[17px] leading-6 break-words md:text-[13px] md:leading-5',
                !live && 'text-muted-foreground',
              ),
            )
            .children(
              task.isJob
                ? h.button
                    .attrs({
                      type: 'button',
                      'aria-expanded': openJob === task.id ? 'true' : 'false',
                    })
                    .class(cn('w-full rounded-sm text-left', focusRingClassName))
                    .on('click', TasksMessage.ToggledJob({ id: task.id }))
                    .children(title)
                : title,
            ),
          task.isJob
            ? null
            : h.p
                .class('truncate text-[14px] text-muted-foreground/80 md:text-xs')
                .children(`${task.model} · ${task.reasoning}`),
          usage === ''
            ? null
            : h.p
                .class(
                  cn(
                    'text-[14px] md:text-xs',
                    live ? 'text-muted-foreground' : 'text-muted-foreground/70',
                  ),
                )
                .children(usage),
          openJob === task.id
            ? JobOutput(h, { key: `job-${task.id}`, props: { id: task.id } })
            : null,
        ),
        live ? stopButton(h, task, stopping === task.id) : null,
      )
    return index === firstEnded
      ? [
          h.p
            .key('earlier')
            .class(
              'px-4 pt-6 pb-1 text-[15px] md:px-3 md:pt-3 md:text-[11px] font-semibold text-muted-foreground/70',
            )
            .children('Earlier'),
          row,
        ]
      : [row]
  })
}
