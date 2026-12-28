import { Api } from '@blob-1/client/api'
import type { Machine } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { LaptopIcon, PlusIcon } from '~/components/icons'
import {
  EmptyState,
  FieldError,
  Page,
  PageError,
  tableRowHoverClassName,
} from '~/components/layout/Page'
import { TableSkeleton } from '~/components/layout/Skeleton'
import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
import { buttonClass } from '~/components/ui/styles'
import { InvalidateQueries, MachinesQuery, queryErrorMessage, queryValue } from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'

import { ConnectMachine } from './ConnectMachine'

const gridClassName =
  'grid grid-cols-[minmax(0,1fr)_auto_32px] items-center gap-x-3 md:grid-cols-[minmax(0,1fr)_140px_200px_32px]'

const MachinesMessage = UiSchema.TaggedEnum({
  RefreshRequested: {},
  ClickedConnect: {},
  ClosedConnect: {},
  Removed: { name: Schema.String },
  Done: { error: Schema.NullOr(Schema.String) },
})

export class RemoveMachine extends Command.Service<RemoveMachine>()('machines/Remove', {
  args: { name: Schema.String },
  success: MachinesMessage,
  invalidates: () => [MachinesQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return args =>
        api.request('machines.remove', args).pipe(
          Effect.match({
            onSuccess: () => MachinesMessage.Done({ error: null }),
            onFailure: err => MachinesMessage.Done({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

/** `Darwin arm64` as people call it. */
const systemLabel = (system: string): string => system.replace('Darwin', 'macOS')

function seenLabel(at: number): string {
  const date = new Date(at * 1000)
  const isToday = date.toDateString() === new Date().toDateString()
  return isToday
    ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

type H = Html.H<typeof MachinesMessage.Type>

function machineRow(h: H, machine: Machine, busy: boolean) {
  return h.li
    .key(machine.name)
    .class(cn(gridClassName, '-mx-2 min-h-11 rounded-[6px] px-2 py-1.5', tableRowHoverClassName))
    .children(
      h.span
        .class('flex min-w-0 items-center gap-2')
        .children(
          LaptopIcon(h, { className: 'size-3.5 shrink-0 text-muted-foreground' }),
          h.span.class('truncate text-sm font-medium').children(machine.name),
        ),
      h.span
        .class('hidden truncate text-xs text-muted-foreground md:block')
        .children(systemLabel(machine.system)),
      h.span
        .class('flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums')
        .children(
          h.span
            .attrs({ 'aria-hidden': 'true' })
            .class(
              cn(
                'size-1.5 shrink-0 rounded-full',
                machine.online ? 'bg-emerald-600' : 'bg-muted-foreground/40',
              ),
            ),
          machine.online ? 'Online' : `Offline since ${seenLabel(machine.seenAt)}`,
        ),
      ConfirmDialog(h, {
        key: `machine-remove-${machine.name}`,
        props: {
          title: `Remove ${machine.name}?`,
          detail: 'The agent can no longer work on it. What runs there now ends.',
          confirmLabel: 'Remove',
          triggerAriaLabel: `Remove ${machine.name}`,
          triggerVariant: 'ghost',
          triggerSize: 'icon-xs',
          icon: 'trash-2',
          tooltip: 'Remove',
          disabled: busy,
          triggerClassName: 'text-muted-foreground hover:bg-destructive/10 hover:text-destructive',
        },
        onEmit: { Confirmed: () => MachinesMessage.Removed({ name: machine.name }) },
      }),
    )
}

/** The computers the agent may work on besides its server. */
export const MachinesPage = Html.component({
  name: 'MachinesPage',
  model: Schema.Struct({
    connecting: Schema.Boolean,
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: MachinesMessage,
  queries: { machines: { query: MachinesQuery, args: () => ({}) } },
}).make({
  init: () => ({ connecting: false, busy: false, error: null }),
  update: {
    RefreshRequested: $ =>
      $.run(InvalidateQueries.make({ keys: ['machines'] }).pipe(Command.asNoop)),
    ClickedConnect: $ => $.evolve({ connecting: true }),
    ClosedConnect: $ => $.evolve({ connecting: false }),
    Removed: ($, { name }) =>
      $.evolve({ busy: true, error: null }).run(RemoveMachine.make({ name })),
    Done: ($, { error }) => $.evolve({ busy: false, error }),
  },
  view: (h, model) => {
    const result = h.queries.machines
    const data = queryValue(result)
    if (data === undefined)
      return Page(
        h,
        { title: 'Machines', width: 'wide' },
        AsyncResult.isFailure(result)
          ? PageError(
              h,
              queryErrorMessage(result, 'Failed to load machines'),
              MachinesMessage.RefreshRequested(),
            )
          : TableSkeleton(h),
      )
    const connect = h.button
      .attrs({ type: 'button' })
      .disabled(model.connecting)
      .class(buttonClass({ size: 'sm' }))
      .on('click', MachinesMessage.ClickedConnect())
      .children(PlusIcon(h, { className: 'size-3.5' }), 'Connect a machine')
    const isEmpty = data.machines.length === 0
    return Page(
      h,
      { title: 'Machines', width: 'wide', actions: isEmpty ? undefined : connect },
      h.div
        .class(isEmpty && !model.connecting ? 'flex flex-1 flex-col' : 'flex flex-col gap-4')
        .children(
          model.error === null ? null : FieldError(h, model.error),
          model.connecting
            ? ConnectMachine(h, {
                key: 'connect',
                props: { ask: null, reason: '' },
                onEmit: { Closed: () => MachinesMessage.ClosedConnect() },
              })
            : null,
          isEmpty
            ? model.connecting
              ? null
              : EmptyState(h, {
                  icon: LaptopIcon,
                  text: 'The agent works on its server only',
                  action: connect,
                })
            : h.ul
                .class('flex flex-col divide-y')
                .children(data.machines.map(machine => machineRow(h, machine, model.busy))),
        ),
    )
  },
})
