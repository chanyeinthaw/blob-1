import { Api } from '@blob-1/client/api'
import type { InboxItem, RunningTask } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { LineIcon } from '~/components/Icon'
import { ChevronDownIcon, XIcon } from '~/components/icons'
import { focusRingClassName } from '~/components/layout/Page'
import { InboxListQuery, queryValue, TasksQuery } from '~/lib/queries'
import { cn } from '~/lib/utils'
import { AppRoute } from '~/routes'

const CardsMessage = UiSchema.TaggedEnum({
  Toggled: {},
  Dismissed: { id: Schema.Int },
  Settled: {},
})

/** Something from the Inbox counts as seen then, and stays there. */
export class DismissCard extends Command.Service<DismissCard>()('webchat/DismissCard', {
  args: { id: Schema.Int },
  success: CardsMessage,
  invalidates: () => [InboxListQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id }) =>
        api.request('inbox.seen', { id }).pipe(Effect.ignore, Effect.as(CardsMessage.Settled()))
    }),
  )
}

const SHOWN = 4

const isUnread = (item: InboxItem) =>
  item.kind === 'thread' ? (item.unreadCount ?? 0) > 0 : item.readAt === null

const plain = (text: string) =>
  text
    .slice(0, 200)
    .replaceAll(/\*\*|[`#>]/g, '')
    .replaceAll(/\s+/g, ' ')

const itemCard = (item: InboxItem) => ({
  key: `item-${item.id}`,
  id: item.id,
  icon: 'inbox' as const,
  title: item.title?.trim() || (item.kind === 'thread' ? 'Thread' : 'Blob-1'),
  note: plain(item.text),
  href:
    item.kind === 'thread'
      ? AppRoute.Thread.href({ params: { threadId: String(item.id) } })
      : AppRoute.InboxItem.href({ params: { id: String(item.id) } }),
})

const taskCard = (task: typeof RunningTask.Type) => ({
  key: `task-${task.id}`,
  id: null,
  icon: task.isJob ? ('terminal' as const) : ('tasks' as const),
  title: task.title || `Task ${task.id}`,
  note: ['', 'model', 'starting'].includes(task.step)
    ? task.isJob
      ? 'Running'
      : 'Working on it'
    : task.step,
  href: AppRoute.Tasks.href(),
})

type Card = ReturnType<typeof itemCard> | ReturnType<typeof taskCard>

const cardClass =
  'pointer-events-auto relative flex h-[62px] items-center gap-3 rounded-[24px] border border-black/[0.08] bg-card pr-2 pl-3 shadow-[0_4px_16px_rgba(0,0,0,0.07)]'

function card(h: Html.H<typeof CardsMessage.Type>, item: Card, others: number) {
  return h.div
    .key(item.key)
    .class(cardClass)
    .children(
      h.a
        .attrs({ href: item.href })
        .class(cn('flex min-w-0 flex-1 items-center gap-3 rounded-2xl', focusRingClassName))
        .children(
          h.span
            .class(
              cn(
                'grid size-[38px] shrink-0 place-items-center rounded-[13px]',
                item.icon === 'inbox'
                  ? 'bg-primary/[0.13] text-primary'
                  : 'bg-amber-600/[0.13] text-amber-600',
              ),
            )
            .children(LineIcon(h, item.icon, 'size-5')),
          h.span
            .class('flex min-w-0 flex-col')
            .children(
              h.span.class('truncate text-[15px] font-semibold').children(item.title),
              h.span.class('truncate text-[13px] text-muted-foreground').children(item.note),
            ),
        ),
      others > 0
        ? h.button
            .attrs({ type: 'button', 'aria-label': `Show all ${others + 1}` })
            .class(
              cn(
                'flex h-11 shrink-0 items-center gap-1 rounded-full px-2.5 text-[14px] font-semibold text-muted-foreground tabular-nums',
                focusRingClassName,
              ),
            )
            .on('click', CardsMessage.Toggled())
            .children(
              String(others + 1),
              ChevronDownIcon(h, { className: 'size-3.5 rotate-180', strokeWidth: 2.4 }),
            )
        : item.id === null
          ? null
          : h.button
              .attrs({ type: 'button', 'aria-label': `Dismiss ${item.title}` })
              .class(
                cn(
                  'grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground',
                  focusRingClassName,
                ),
              )
              .on('click', CardsMessage.Dismissed({ id: item.id }))
              .children(XIcon(h, { className: 'size-4' })),
    )
}

/**
 * Over the message box on a phone: what waits for the owner in the Inbox, then the tasks that run, as one
 * stack of cards, like `Waiting.swift` in the iPhone app.
 */
export const WaitingCards = Html.component({
  name: 'WaitingCards',
  model: Schema.Struct({ open: Schema.Boolean }),
  message: CardsMessage,
  queries: {
    inbox: { query: InboxListQuery, args: () => ({ status: 'open' as const }) },
    tasks: { query: TasksQuery, args: () => ({}) },
  },
}).make({
  init: () => ({ open: false }),
  update: {
    Toggled: $ => $.evolve({ open: open => !open }),
    Dismissed: ($, { id }) => $.run(DismissCard.make({ id })),
    Settled: $ => $.model,
  },
  view: (h, model) => {
    const items = (queryValue(h.queries.inbox)?.items ?? []).filter(isUnread).map(itemCard)
    const running = (queryValue(h.queries.tasks)?.tasks ?? []).filter(
      task => task.status === 'running',
    )
    const cards: ReadonlyArray<Card> = [...items, ...running.map(taskCard)]
    const box = h.div.class('waiting-cards flex flex-col gap-2 pb-1.5 empty:hidden md:hidden')
    const [first] = cards
    if (first === undefined) return box
    if (model.open && cards.length > 1) {
      return box.children(
        ...cards.slice(0, SHOWN).map(item => card(h, item, 0)),
        h.div
          .class(
            'pointer-events-auto flex justify-center gap-6 text-[14px] font-semibold text-muted-foreground',
          )
          .children(
            h.button
              .attrs({ type: 'button' })
              .class('h-8')
              .on('click', CardsMessage.Toggled())
              .children('Show less'),
            cards.length > SHOWN
              ? h.a
                  .attrs({ href: AppRoute.Inbox.href() })
                  .class('grid h-8 place-items-center')
                  .children('All in Inbox')
              : null,
          ),
      )
    }
    return box.children(
      h.div
        .class('relative pb-[7px]')
        .children(
          cards.length > 1
            ? h.span.class(
                'absolute inset-x-3.5 bottom-0 h-10 rounded-[24px] border border-black/[0.08] bg-card',
              )
            : null,
          card(h, first, cards.length - 1),
        ),
    )
  },
})
