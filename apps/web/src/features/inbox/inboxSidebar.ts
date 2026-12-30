import { InboxItem } from '@blob-1/contracts'
import { Html } from 'effect/ui/html'
import {
  BellIcon,
  CornerUpLeftIcon,
  InboxIcon,
  MessageSquareIcon,
  SearchIcon,
  XIcon,
} from '~/components/icons'
import { EmptyState, focusRingClassName } from '~/components/layout/Page'
import { ListSkeleton } from '~/components/layout/Skeleton'
import { LineIcon } from '~/components/Icon'
import { PhoneHeader } from '~/components/layout/Phone'
import { TipButton } from '~/components/ui/TipButton'
import { buttonClass } from '~/components/ui/styles'
import { cn } from '~/lib/utils'
import { AppRoute, InboxFilter } from '~/routes'
import { filterOptions, inboxTabClass, inboxTabCountClass, inboxTabsClassName } from './inboxTabs'
import { InboxMessage } from './inboxMessages'
import { renderItemActions } from './inboxActions'

function itemParts(item: InboxItem) {
  const title = item.title?.trim() || null
  const body = item.text
    .replace(/[*_`~#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const fallback = body || item.files?.[0]?.name || 'Notification'
  return {
    title,
    body,
    headline: title ?? fallback,
    subtitle: title && body ? body : null,
  }
}

function formatShortTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000) - ts)
  if (diffSec < 60) return 'now'
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`
  return new Date(ts * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function emptyLabelFor(filter: InboxFilter, showArchive: boolean, searching: boolean): string {
  if (searching) return 'No matching items'
  if (showArchive) return 'No archived items'
  if (filter === 'thread') return 'No thread updates'
  if (filter === 'notify') return 'No notifications'
  return 'All caught up'
}

function renderInboxFeed(
  h: Html.H<typeof InboxMessage.Type>,
  opts: {
    readonly feedLoading: boolean
    readonly visibleItems: ReadonlyArray<InboxItem>
    readonly selectedId: number | undefined
    readonly searching: boolean
    readonly showArchive: boolean
    readonly filter: InboxFilter
    readonly hasMore: boolean
    readonly loadingOlder: boolean
  },
) {
  const canLoadOlder =
    opts.hasMore && !opts.showArchive && !opts.searching && opts.filter !== 'thread'
  return h.div
    .class(
      'flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain pb-[calc(1rem+var(--mobile-nav-clearance))] md:pb-2',
    )
    .children(
      opts.feedLoading && opts.visibleItems.length === 0
        ? ListSkeleton(h)
        : opts.visibleItems.length === 0
          ? EmptyState(h, {
              icon: opts.searching ? SearchIcon : InboxIcon,
              text: emptyLabelFor(opts.filter, opts.showArchive, opts.searching),
            })
          : h.ul
              .class('flex flex-col gap-0.5 px-2 py-1.5 md:py-1')
              .children(
                opts.visibleItems.map(item =>
                  renderInboxRow(
                    h,
                    item,
                    item.id === opts.selectedId,
                    opts.searching && Boolean(item.archived),
                  ),
                ),
              ),
      canLoadOlder
        ? h.div.class('p-2').children(
            h.button
              .attrs({ type: 'button' })
              .disabled(opts.loadingOlder)
              .class(
                buttonClass({
                  variant: 'ghost',
                  size: 'sm',
                  className: 'w-full text-muted-foreground',
                }),
              )
              .on('click', InboxMessage.ClickedLoadOlder())
              .children(opts.loadingOlder ? 'Loading…' : 'Load earlier'),
          )
        : null,
    )
}

/** The archive toggle and "Mark all done"; `place` keeps their component keys apart. */
function renderInboxListButtons(
  h: Html.H<typeof InboxMessage.Type>,
  place: 'strip' | 'list',
  showArchive: boolean,
  hasOpenItems: boolean,
) {
  return h.div.class('flex items-center gap-0.5').children(
    TipButton(h, {
      key: `toggle-archive-${place}`,
      props: {
        tip: showArchive ? 'Back to Inbox' : 'Archived',
        ariaLabel: showArchive ? 'Show open Inbox' : 'Show archived items',
        icon: 'archive',
        variant: showArchive ? 'secondary' : 'ghost',
        size: 'icon-sm',
        iconClassName: 'size-4',
        side: 'bottom',
        sideOffset: 6,
      },
      onEmit: { Clicked: () => InboxMessage.ToggledArchive() },
    }),
    !showArchive && hasOpenItems
      ? TipButton(h, {
          key: `mark-all-done-${place}`,
          props: {
            tip: 'Mark all done',
            ariaLabel: 'Mark all done',
            icon: 'check-check',
            variant: 'ghost',
            size: 'icon-sm',
            iconClassName: 'size-4',
            side: 'bottom',
            sideOffset: 6,
          },
          onEmit: { Clicked: () => InboxMessage.ClickedMarkAllDone() },
        })
      : null,
  )
}

/** The desktop title strip: the list's name and buttons, then the open item's actions. */
export function renderInboxStrip(
  h: Html.H<typeof InboxMessage.Type>,
  showArchive: boolean,
  hasOpenItems: boolean,
  item: InboxItem | null,
) {
  return h.header
    .class('hidden h-[38px] shrink-0 items-center gap-2 md:flex')
    .children(
      h.h1
        .class('shrink-0 pl-[9px] text-[13px] font-semibold text-foreground')
        .children(showArchive ? 'Archived' : 'Inbox'),
      renderInboxListButtons(h, 'strip', showArchive, hasOpenItems),
      h.div
        .class('ml-auto flex items-center gap-1')
        .children(item === null ? null : renderItemActions(h, item)),
    )
}

function renderInboxSidebarHeader(
  h: Html.H<typeof InboxMessage.Type>,
  showArchive: boolean,
  hasOpenItems: boolean,
) {
  return PhoneHeader(h, {
    middle: h.h1.children(showArchive ? 'Archived' : 'Inbox'),
    right: renderInboxListButtons(h, 'list', showArchive, hasOpenItems),
  })
}

function renderInboxSearchBar(h: Html.H<typeof InboxMessage.Type>, searchQuery: string) {
  return h.div
    .class('order-last shrink-0 px-4 pt-1 pb-2 md:order-none md:px-2.5 md:pt-2.5 md:pb-1.5')
    .children(
      h.div.class('relative flex items-center').children(
        LineIcon(
          h,
          'search',
          'pointer-events-none absolute left-4 size-[22px] md:left-2.5 md:size-3.5 md:text-muted-foreground',
        ),
        h.input
          .attrs({
            type: 'search',
            'aria-label': 'Search inbox and archive',
            placeholder: 'Search',
          })
          .value(searchQuery)
          .class(
            cn(
              'h-12 w-full rounded-full border border-black/[0.09] bg-card pr-9 pl-12 text-[17px] text-foreground shadow-[0_4px_16px_rgba(0,0,0,0.05)] placeholder:text-muted-foreground/80 md:h-7 md:rounded-[7px] md:border-border/70 md:bg-background md:pr-7 md:pl-8 md:text-xs md:shadow-none',
              focusRingClassName,
            ),
          )
          .on('input', ({ value }) => InboxMessage.UpdatedQuery({ value })),
        searchQuery !== ''
          ? h.button
              .attrs({ type: 'button', 'aria-label': 'Clear search' })
              .class(
                'absolute right-3 md:right-1.5 grid size-5 place-items-center rounded text-muted-foreground hover:text-foreground',
              )
              .on('click', InboxMessage.UpdatedQuery({ value: '' }))
              .children(XIcon(h, { className: 'size-3.5' }))
          : null,
      ),
    )
}

export function renderInboxSidebar(
  h: Html.H<typeof InboxMessage.Type>,
  model: {
    readonly openItems: ReadonlyArray<InboxItem>
    readonly archiveItems: ReadonlyArray<InboxItem>
    readonly archiveLoading: boolean
    readonly searchQuery: string
    readonly searchItems: ReadonlyArray<InboxItem>
    readonly searchLoading: boolean
    readonly filter: InboxFilter
    readonly showArchive: boolean
    readonly hasMore: boolean
    readonly loadingOlder: boolean
  },
  selectedId: number | undefined,
  catchUpUnread: number,
) {
  const searching = model.searchQuery.trim().length > 0
  const rawItems = searching
    ? model.searchItems
    : model.showArchive
      ? model.archiveItems
      : model.openItems
  const feedLoading = searching
    ? model.searchLoading
    : model.showArchive
      ? model.archiveLoading
      : false
  const notifyCount = rawItems.filter(i => i.kind === 'notify').length
  const threadCount = rawItems.filter(i => i.kind === 'thread').length
  const counts = {
    all: notifyCount + threadCount,
    notify: notifyCount,
    thread: threadCount,
  }
  const visibleItems =
    model.filter === 'all' ? rawItems : rawItems.filter(i => i.kind === model.filter)

  return h.aside
    .class(
      cn(
        'flex min-h-0 min-w-0 flex-col bg-background md:w-[310px] md:shrink-0 md:border-r md:border-border/70 md:bg-transparent',
        selectedId !== undefined ? 'hidden md:flex' : 'flex-1 md:flex-none',
      ),
    )
    .children(
      renderInboxSidebarHeader(h, model.showArchive, model.openItems.length > 0),
      renderInboxSearchBar(h, model.searchQuery),
      h.div
        .attrs({ role: 'tablist', 'aria-label': 'Filter inbox' })
        .class(inboxTabsClassName)
        .children(
          ...filterOptions.map(option => {
            const active = model.filter === option.id
            const count = counts[option.id]
            return h.button
              .key(option.id)
              .attrs({
                type: 'button',
                role: 'tab',
                'aria-selected': active ? 'true' : 'false',
              })
              .class(inboxTabClass(active))
              .on('click', InboxMessage.ChangedFilter({ filter: option.id }))
              .children(
                h.span.children(option.label),
                count > 0 ? h.span.class(inboxTabCountClass(active)).children(String(count)) : null,
              )
          }),
          h.a
            .attrs({ href: AppRoute.CatchUp.href(), role: 'tab', 'aria-selected': 'false' })
            .class(inboxTabClass(false))
            .children(
              h.span.children('Catch Up'),
              catchUpUnread > 0
                ? h.span.class(inboxTabCountClass(false)).children(String(catchUpUnread))
                : null,
            ),
        ),
      renderInboxFeed(h, {
        feedLoading,
        visibleItems,
        selectedId,
        searching,
        showArchive: model.showArchive,
        filter: model.filter,
        hasMore: model.hasMore,
        loadingOlder: model.loadingOlder,
      }),
    )
}

function renderInboxRowAction(
  h: Html.H<typeof InboxMessage.Type>,
  id: number,
  isArchived: boolean,
) {
  return h.div
    .class(
      'pointer-events-none absolute top-1.5 right-1.5 opacity-0 transition-opacity group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100',
    )
    .children(
      TipButton(h, {
        key: `row-act-${id}`,
        props: {
          tip: isArchived ? 'Reopen' : 'Done',
          ariaLabel: isArchived ? 'Move back to Inbox' : 'Mark as done',
          icon: isArchived ? 'rotate-ccw' : 'check',
          variant: 'outline',
          size: 'icon-xs',
          className: 'bg-card shadow-xs',
          iconClassName: 'size-3.5',
        },
        onEmit: {
          Clicked: () =>
            isArchived ? InboxMessage.ReopenedItem({ id }) : InboxMessage.MarkedDone({ id }),
        },
      }),
    )
}

function renderInboxRow(
  h: Html.H<typeof InboxMessage.Type>,
  item: InboxItem,
  active: boolean,
  showDoneTag: boolean,
) {
  const { title, headline, subtitle } = itemParts(item)
  const isThread = item.kind === 'thread'
  const isRead = item.readAt !== null
  const isArchived = Boolean(item.archived)
  const highlighted = !isRead
  const mutedTitle = isRead || isArchived

  return h.li
    .key(String(item.id))
    .class('group/row relative')
    .children(
      h.a
        .attrs({ href: AppRoute.InboxItem.href({ params: { id: String(item.id) } }) })
        .class(
          cn(
            'flex min-h-[60px] items-start gap-2.5 rounded-[12px] px-3 py-3 transition-colors md:min-h-0 md:gap-2 md:rounded-[8px] md:px-2.5 md:py-2',
            focusRingClassName,
            active ? 'bg-nav-active text-foreground' : 'hover:bg-accent',
          ),
        )
        .children(
          h.span
            .attrs({ 'aria-hidden': 'true' })
            .class(
              cn(
                'mt-0.5 grid size-7 shrink-0 place-items-center rounded-[7px] md:size-6 md:rounded-[6px]',
                highlighted
                  ? 'bg-primary/10 text-primary'
                  : 'bg-secondary/80 text-muted-foreground',
              ),
            )
            .children(
              isThread
                ? MessageSquareIcon(h, { className: 'size-3.5 md:size-3', strokeWidth: 1.75 })
                : BellIcon(h, { className: 'size-3.5 md:size-3', strokeWidth: 1.75 }),
            ),
          h.div
            .class('min-w-0 flex-1')
            .children(
              h.div
                .class('flex items-baseline justify-between gap-2.5 md:gap-2')
                .children(
                  h.p
                    .class(
                      cn(
                        'min-w-0 text-[16px] leading-[22px] break-words [overflow-wrap:anywhere] md:text-[13px] md:leading-[18px]',
                        mutedTitle
                          ? 'font-normal text-foreground/80'
                          : 'font-semibold text-foreground md:font-medium',
                        title ? 'line-clamp-2 md:line-clamp-1' : 'line-clamp-2',
                      ),
                    )
                    .children(headline),
                  h.time
                    .class(
                      'shrink-0 text-[13px] text-[#87888a] tabular-nums transition-opacity group-hover/row:opacity-0 group-focus-within/row:opacity-0 md:text-[11px]',
                    )
                    .children(formatShortTime(item.createdAt)),
                ),
              subtitle
                ? h.p
                    .class(
                      'mt-1 line-clamp-2 text-[14px] leading-[20px] [overflow-wrap:anywhere] text-muted-foreground md:mt-0.5 md:line-clamp-1 md:text-[12px] md:leading-[16px]',
                    )
                    .children(subtitle)
                : null,
              renderInboxRowMeta(h, item, showDoneTag),
            ),
        ),
      renderInboxRowAction(h, item.id, isArchived),
    )
}

function renderInboxRowMeta(
  h: Html.H<typeof InboxMessage.Type>,
  item: InboxItem,
  showDoneTag: boolean,
) {
  const unreadCount = item.kind === 'thread' ? (item.unreadCount ?? 0) : 0
  if (!showDoneTag && unreadCount === 0 && item.replyCount === 0) return null
  return h.div
    .class(
      'mt-1.5 flex flex-wrap items-center gap-2 text-[12px] text-muted-foreground md:mt-1 md:text-[11px]',
    )
    .children(
      showDoneTag
        ? h.span
            .class(
              'rounded bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground',
            )
            .children('Done')
        : null,
      unreadCount > 0
        ? h.span
            .class('inline-flex items-center gap-1 font-medium text-destructive tabular-nums')
            .children(
              h.span.attrs({ 'aria-hidden': 'true' }).class('size-1.5 rounded-full bg-destructive'),
              `${unreadCount} new`,
            )
        : null,
      item.replyCount > 0
        ? h.span
            .class('inline-flex items-center gap-1 tabular-nums')
            .children(
              CornerUpLeftIcon(h, { className: 'size-3', strokeWidth: 1.75 }),
              item.replyCount === 1 ? '1 reply' : `${item.replyCount} replies`,
            )
        : null,
    )
}
