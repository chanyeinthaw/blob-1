import { InboxItem } from '@blob-1/contracts'
import { Html } from 'effect/ui/html'
import {
  ArrowUpRightIcon,
  CheckIcon,
  MessageSquareIcon,
  RotateCcwIcon,
  XIcon,
} from '~/components/icons'
import { buttonClass } from '~/components/ui/styles'
import { cn } from '~/lib/utils'
import { AppRoute } from '~/routes'
import { InboxMessage } from './inboxMessages'

const itemActionClassName =
  'h-9 rounded-full px-3.5 text-[14px] md:h-7 md:rounded-[7px] md:px-2.5 md:text-xs'

/** "Done" or "Reopen", and the way to the item's place in chat. */
export function renderItemActions(h: Html.H<typeof InboxMessage.Type>, item: InboxItem) {
  const thread = item.kind === 'thread'
  const chatClassName = buttonClass({
    variant: 'ghost',
    size: 'sm',
    className: cn(itemActionClassName, 'text-muted-foreground'),
  })
  return h.div.class('contents').children(
    thread
      ? h.button
          .attrs({ type: 'button' })
          .class(chatClassName)
          .on('click', InboxMessage.OpenedThreadInChat({ id: item.id }))
          .children('Open in chat', ArrowUpRightIcon(h, { className: 'size-3.5' }))
      : item.replyCount > 0
        ? h.a
            .attrs({ href: AppRoute.Chat.href() })
            .class(chatClassName)
            .children(
              MessageSquareIcon(h, { className: 'size-3.5', strokeWidth: 1.75 }),
              'View in chat',
            )
        : null,
    h.button
      .attrs({ type: 'button' })
      .class(buttonClass({ variant: 'outline', size: 'sm', className: itemActionClassName }))
      .on(
        'click',
        item.archived
          ? InboxMessage.ReopenedItem({ id: item.id })
          : InboxMessage.MarkedDone({ id: item.id }),
      )
      .children(
        item.archived
          ? RotateCcwIcon(h, { className: 'size-4 md:size-3.5', strokeWidth: 1.75 })
          : CheckIcon(h, { className: 'size-4 md:size-3.5', strokeWidth: 1.75 }),
        item.archived ? 'Reopen' : 'Done',
      ),
    thread
      ? h.button
          .attrs({ type: 'button', 'aria-label': 'Close' })
          .class(buttonClass({ variant: 'ghost', size: 'icon-sm' }))
          .on('click', InboxMessage.ClosedDetail())
          .children(XIcon(h, { className: 'size-4' }))
      : null,
  )
}
