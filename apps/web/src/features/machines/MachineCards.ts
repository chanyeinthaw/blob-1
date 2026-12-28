import type { MachinesPayload } from '@blob-1/contracts'
import { Schema } from 'effect'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { LaptopIcon } from '~/components/icons'
import { focusRingClassName } from '~/components/layout/Page'
import { MachinesQuery, queryValue } from '~/lib/queries'
import { cn } from '~/lib/utils'

import { ConnectMachine } from './ConnectMachine'

const CardsMessage = UiSchema.TaggedEnum({
  Opened: { id: Schema.String, reason: Schema.String },
  Closed: {},
})

/** The agent's offers to connect a machine, over the composer. An open one stays when a machine took it, to say so. */
export const MachineCards = Html.component({
  name: 'MachineCards',
  model: Schema.Struct({
    open: Schema.NullOr(Schema.Struct({ id: Schema.String, reason: Schema.String })),
  }),
  message: CardsMessage,
  queries: { machines: { query: MachinesQuery, args: () => ({}) } },
}).make({
  init: () => ({ open: null }),
  update: {
    Opened: ($, open) => $.set({ open: { id: open.id, reason: open.reason } }),
    Closed: $ => $.set({ open: null }),
  },
  view: (h, model) =>
    h.div.class('flex flex-col items-start gap-1.5 empty:hidden').children(
      model.open === null
        ? null
        : ConnectMachine(h, {
            key: `connect-${model.open.id}`,
            props: { ask: model.open.id, reason: model.open.reason },
            onEmit: { Closed: () => CardsMessage.Closed() },
          }),
      ...(queryValue(h.queries.machines)?.asks ?? [])
        .filter(ask => ask.id !== model.open?.id)
        .map(ask =>
          h.button
            .key(ask.id)
            .attrs({ type: 'button', 'aria-expanded': 'false' })
            .class(
              cn(
                'pointer-events-auto inline-flex h-8 max-w-full min-w-0 items-center gap-1.5 rounded-full border border-border bg-card px-2.5 text-[13px] shadow-[var(--shadow-card)] hover:bg-accent md:h-6 md:text-xs',
                focusRingClassName,
              ),
            )
            .on('click', CardsMessage.Opened({ id: ask.id, reason: ask.reason }))
            .children(
              LaptopIcon(h, { className: 'size-3 shrink-0 text-primary' }),
              h.span.class('truncate').children('Connect a machine'),
            ),
        ),
    ),
})

/** Whether there is anything over the composer. */
export const hasMachineCards = (data: MachinesPayload | undefined): boolean =>
  data !== undefined && data.asks.length > 0
