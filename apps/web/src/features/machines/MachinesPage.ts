import { Api } from '@blob-1/client/api'
import type { Machine } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { ColorIcon, LineIcon } from '~/components/Icon'
import { Dialog } from 'effect/ui/kit'

import { ChevronLeftIcon, PlusIcon } from '~/components/icons'
import {
  FieldError,
  focusRingClassName,
  Framed,
  PageError,
  TitleStrip,
} from '~/components/layout/Page'
import { ListSkeleton } from '~/components/layout/Skeleton'
import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
import { buttonClass, dialogBackdropClass, dialogViewportClass } from '~/components/ui/styles'
import { PhoneBackButton, PhoneHeader, phoneButtonClass } from '~/components/layout/Phone'
import { AppRoute } from '~/routes'
import { MachineTasks } from '~/features/webchat/TasksPanel'
import { InvalidateQueries, MachinesQuery, queryErrorMessage, queryValue } from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'

import { ConnectMachine } from './ConnectMachine'

const MachinesMessage = UiSchema.TaggedEnum({
  RefreshRequested: {},
  ClickedConnect: {},
  ClosedConnect: {},
  Selected: { name: Schema.String },
  ClickedBack: {},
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

/** One place the agent works at, as the page shows it. The server's `name` is empty. */
interface Place {
  readonly name: string
  readonly label: string
  readonly about: string
  readonly online: boolean
  readonly state: string
}

const server = (): Place => ({
  name: '',
  label: window.location.hostname.split('.')[0] ?? 'server',
  about: 'Server',
  online: true,
  state: 'Online',
})

const placeOf = (machine: Machine): Place => ({
  name: machine.name,
  label: machine.name,
  about: [systemLabel(machine.system), machine.version].filter(part => part !== '').join(' · '),
  online: machine.online,
  state: machine.online ? 'Online' : `Offline since ${seenLabel(machine.seenAt)}`,
})

function statusDot(h: H, online: boolean) {
  return h.span
    .attrs({ 'aria-hidden': 'true' })
    .class(
      cn('size-[7px] shrink-0 rounded-full', online ? 'bg-emerald-600' : 'bg-muted-foreground/40'),
    )
}

function listItem(h: H, place: Place, active: boolean) {
  const icon = place.name === '' ? 'server' : 'laptop'
  return h.button
    .key(place.name)
    .attrs({ type: 'button', 'aria-current': active ? 'true' : undefined })
    .class(
      cn(
        'flex h-[68px] w-full shrink-0 items-center gap-4 border-x border-b border-black/[0.08] bg-card px-4 text-left text-[17px] first:rounded-t-[26px] first:border-t last:rounded-b-[26px] md:h-9 md:gap-2.5 md:rounded-[7px]! md:border-0! md:bg-transparent md:px-2.5 md:text-[13px] md:hover:bg-accent',
        active && 'md:bg-accent!',
        !place.online && 'text-muted-foreground',
        focusRingClassName,
      ),
    )
    .on('click', MachinesMessage.Selected({ name: place.name }))
    .children(
      ColorIcon(h, icon, 'size-[30px] md:hidden'),
      LineIcon(h, icon, 'hidden size-3.5 text-muted-foreground md:inline-block'),
      h.span.class('min-w-0 flex-1 truncate md:font-medium').children(place.label),
      statusDot(h, place.online),
      h.span.class('sr-only').children(place.state),
    )
}

function removeButton(h: H, name: string, busy: boolean) {
  return ConfirmDialog(h, {
    key: `machine-remove-${name}`,
    props: {
      title: `Remove ${name}?`,
      detail: 'The agent can no longer work on it. What runs there now ends.',
      confirmLabel: 'Remove',
      triggerLabel: 'Remove',
      triggerVariant: 'outline',
      triggerSize: 'sm',
      disabled: busy,
    },
    onEmit: { Confirmed: () => MachinesMessage.Removed({ name }) },
  })
}

function details(h: H, place: Place, busy: boolean) {
  return h.div
    .key(`details-${place.name}`)
    .class('flex min-h-0 flex-1 flex-col')
    .children(
      h.div
        .class('flex items-start gap-3 border-b border-border/70 px-4 py-3.5 md:px-5')
        .children(
          h.div
            .class('min-w-0 flex-1')
            .children(
              h.div
                .class('flex items-center gap-2.5')
                .children(
                  h.h2.class('truncate text-[16px] font-semibold').children(place.label),
                  h.span
                    .class('flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground')
                    .children(statusDot(h, place.online), place.state),
                ),
              h.p.class('mt-0.5 truncate text-xs text-muted-foreground').children(place.about),
            ),
          place.name === '' ? null : removeButton(h, place.name, busy),
        ),
      h.div
        .class('flex min-h-0 flex-1 flex-col overflow-y-auto md:px-2')
        .children(MachineTasks(h, { key: `tasks-${place.name}`, props: { machine: place.name } })),
    )
}

/** The list, and beside it the details of one. A phone shows one of the two. */
function split(
  h: H,
  machines: ReadonlyArray<Machine>,
  { selected, busy, error }: { selected: string | null; busy: boolean; error: string | null },
) {
  const places = [server(), ...machines.map(placeOf)]
  const chosen = places.find(place => place.name === selected)
  const shown = chosen ?? server()
  return h.div.class('flex min-h-0 min-w-0 flex-1').children(
    h.nav
      .attrs({ 'aria-label': 'Devices' })
      .class(
        cn(
          'w-full flex-col overflow-y-auto px-4 pt-3 pb-4 md:flex md:gap-0.5 md:p-2 md:w-[220px] md:shrink-0 md:border-r md:border-border/70',
          chosen === undefined ? 'flex' : 'hidden',
        ),
      )
      .children(places.map(place => listItem(h, place, place.name === shown.name))),
    h.div
      .class(cn('min-w-0 flex-1 flex-col md:flex', chosen === undefined ? 'hidden' : 'flex'))
      .children(
        error === null ? null : h.div.class('px-5 pt-2').children(FieldError(h, error)),
        details(h, shown, busy),
      ),
  )
}

function connectDialog(h: H, open: boolean) {
  return Dialog(h, {
    props: { open },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => MachinesMessage.ClosedConnect(),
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
              .attrs({ 'aria-label': 'Connect a device' })
              .class('w-[460px] max-w-full outline-none')
              .children(
                ConnectMachine(h, {
                  key: 'connect',
                  props: { ask: null, reason: '' },
                  onEmit: { Closed: () => MachinesMessage.ClosedConnect() },
                }),
              ),
          ),
      ) ?? h.text(''),
  })
}

/** Where the agent can work: its server and the computers connected to it, and what it does on each. */
export const MachinesPage = Html.component({
  name: 'MachinesPage',
  model: Schema.Struct({
    /** Empty is the server. A phone shows the list until one is chosen. */
    selected: Schema.NullOr(Schema.String),
    connecting: Schema.Boolean,
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: MachinesMessage,
  queries: { machines: { query: MachinesQuery, args: () => ({}) } },
}).make({
  init: () => ({ selected: null, connecting: false, busy: false, error: null }),
  update: {
    RefreshRequested: $ =>
      $.run(InvalidateQueries.make({ keys: ['machines'] }).pipe(Command.asNoop)),
    ClickedConnect: $ => $.evolve({ connecting: true }),
    ClosedConnect: $ => $.evolve({ connecting: false }),
    Selected: ($, { name }) => $.evolve({ selected: name, error: null }),
    ClickedBack: $ => $.evolve({ selected: null }),
    Removed: ($, { name }) =>
      $.evolve({ busy: true, error: null }).run(RemoveMachine.make({ name })),
    Done: ($, { error }) =>
      $.evolve({ busy: false, error, selected: error === null ? null : $.model.selected }),
  },
  view: (h, model) => {
    const result = h.queries.machines
    const machines = queryValue(result)?.machines
    const connect = h.button
      .attrs({ type: 'button' })
      .class(buttonClass({ size: 'sm' }))
      .on('click', MachinesMessage.ClickedConnect())
      .children(PlusIcon(h, { className: 'size-3.5' }), 'Connect a device')
    return Framed(
      h,
      h.div.class('shrink-0').children(
        PhoneHeader(h, {
          left:
            model.selected === null
              ? PhoneBackButton(h, AppRoute.More.href(), 'Back to More')
              : h.button
                  .attrs({ type: 'button', 'aria-label': 'All devices' })
                  .class(phoneButtonClass)
                  .on('click', MachinesMessage.ClickedBack())
                  .children(
                    ChevronLeftIcon(h, { className: 'mr-0.5 size-[22px]', strokeWidth: 2.2 }),
                  ),
          middle: h.h1.children('Devices'),
          right: h.button
            .attrs({ type: 'button', 'aria-label': 'Connect a device' })
            .class(phoneButtonClass)
            .on('click', MachinesMessage.ClickedConnect())
            .children(PlusIcon(h, { className: 'size-[22px]', strokeWidth: 2 })),
        }),
        TitleStrip(h, 'Devices', [connect], { mobile: false }),
      ),
      h.div
        .class('flex min-h-0 min-w-0 flex-1 flex-col')
        .children(
          machines !== undefined
            ? split(h, machines, model)
            : AsyncResult.isFailure(result)
              ? h.div
                  .class('p-6')
                  .children(
                    PageError(
                      h,
                      queryErrorMessage(result, 'Failed to load devices'),
                      MachinesMessage.RefreshRequested(),
                    ),
                  )
              : ListSkeleton(h),
          connectDialog(h, model.connecting),
        ),
    )
  },
})
