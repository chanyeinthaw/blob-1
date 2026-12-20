import { Api } from '@blob-1/client/api'
import { InboxItem, InboxPage as InboxPagePayload } from '@blob-1/contracts'
import { Duration, Effect, Schema } from 'effect'
import { Command, Component, Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Toaster } from 'effect/ui/kit'

import {
  ArrowUpIcon,
  BellIcon,
  CheckIcon,
  ChevronLeftIcon,
  CornerUpLeftIcon,
  InboxIcon,
  MessageSquareIcon,
  RotateCcwIcon,
  SearchIcon,
  XIcon,
} from '~/components/icons'
import { EmptyLine, PageError, focusRingClassName } from '~/components/layout/Page'
import { MarkdownView } from '~/components/ui/Markdown'
import { TipButton } from '~/components/ui/TipButton'
import { buttonClass } from '~/components/ui/styles'
import { ChatImageGallery } from '~/features/webchat/ChatImages'
import { AttachComposerInput, type ComposerInputEvent } from '~/features/webchat/chatMounts'
import { SecretRequestForm } from '~/features/webchat/SecretRequestForm'
import { ThreadPane } from '~/features/webchat/ThreadPane'
import { changeSubscription, formatApiError, notifyError } from '~/lib/runtime'
import { cn } from '~/lib/utils'
import { AppNavigation, AppRoute } from '~/routes'

import { InboxAttachments } from './InboxAttachments'

const InboxFilter = Schema.Literals(['all', 'notify', 'thread'])
type InboxFilter = typeof InboxFilter.Type

const filterOptions: ReadonlyArray<{ readonly id: InboxFilter; readonly label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'notify', label: 'Notifications' },
  { id: 'thread', label: 'Threads' },
]

function itemUiLabel(item: InboxItem): string | null {
  if (!item.ui) return null
  return item.ui.component === 'OpenUI' ? item.ui.title : item.ui.label
}

function itemParts(item: InboxItem) {
  const title = item.title?.trim() || null
  const body = item.text
    .replace(/[*_`~#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const uiLabel = itemUiLabel(item)
  const fallback = body || uiLabel || item.files?.[0]?.name || 'Notification'
  return {
    title,
    body,
    uiLabel,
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

function formatFullTime(ts: number): string {
  return new Date(ts * 1000).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

function mergeLatest(current: ReadonlyArray<InboxItem>, incoming: InboxPagePayload) {
  const incomingIds = new Set(incoming.items.map(item => item.id))
  const oldestNotifyId = incoming.items.findLast(item => item.kind === 'notify')?.id
  if (oldestNotifyId === undefined) return { items: incoming.items, hasMore: incoming.hasMore }
  const tail = current.filter(
    item => item.kind === 'notify' && item.id < oldestNotifyId && !incomingIds.has(item.id),
  )
  return {
    items: [...incoming.items, ...tail],
    hasMore: tail.length > 0 ? true : incoming.hasMore,
  }
}

function nextIdAfterDone(items: ReadonlyArray<InboxItem>, doneId: number): number | null {
  const index = items.findIndex(item => item.id === doneId)
  if (index === -1) return null
  return items[index + 1]?.id ?? items[index - 1]?.id ?? null
}

function emptyLabelFor(filter: InboxFilter, showArchive: boolean, searching: boolean): string {
  if (searching) return 'No matching items'
  if (showArchive) return 'No archived items'
  if (filter === 'thread') return 'No thread updates'
  if (filter === 'notify') return 'No notifications'
  return 'All caught up'
}

const InboxMessage = UiSchema.TaggedEnum({
  LoadedOpen: { page: InboxPagePayload },
  LoadOpenFailed: { error: Schema.String },
  LoadedOlder: { page: InboxPagePayload },
  LoadOlderFailed: {},
  LoadedArchive: { page: InboxPagePayload },
  ArchiveFailed: {},
  LoadedSearch: { query: Schema.String, page: InboxPagePayload },
  SearchFailed: {},
  LoadedRemoteItem: { id: Schema.Int, item: Schema.NullOr(InboxItem) },
  RemoteItemFailed: { id: Schema.Int, error: Schema.String },
  RefreshRequested: {},
  ChangedFilter: { filter: InboxFilter },
  ToggledArchive: {},
  UpdatedQuery: { value: Schema.String },
  DebouncedQuery: { query: Schema.String },
  ClickedLoadOlder: {},
  MarkedDone: { id: Schema.Int },
  ReopenedItem: { id: Schema.Int },
  ClickedMarkAllDone: {},
  UpdatedFollowUp: { value: Schema.String },
  SubmittedFollowUp: {},
  FollowUpSent: { quoteId: Schema.Int, page: InboxPagePayload },
  FollowUpFailed: { error: Schema.String },
  ClosedDetail: {},
  OpenedThreadInChat: { id: Schema.Int },
  RetryRemote: { id: Schema.Int },
  SelectedIdChanged: { id: Schema.NullOr(Schema.Int) },
})

export class FetchInboxOpen extends Command.Service<FetchInboxOpen>()('inbox/FetchOpen', {
  success: InboxMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return () =>
        api.request('inbox.list', { limit: 50 }).pipe(
          Effect.match({
            onSuccess: page => InboxMessage.LoadedOpen({ page }),
            onFailure: err => InboxMessage.LoadOpenFailed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class FetchInboxOlder extends Command.Service<FetchInboxOlder>()('inbox/FetchOlder', {
  args: { before: Schema.Int },
  success: InboxMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const toaster = yield* Toaster
      return ({ before }) =>
        api.request('inbox.list', { before, limit: 50 }).pipe(
          Effect.matchEffect({
            onSuccess: page => Effect.succeed(InboxMessage.LoadedOlder({ page })),
            onFailure: err =>
              notifyError(toaster, formatApiError(err)).pipe(
                Effect.as(InboxMessage.LoadOlderFailed()),
              ),
          }),
        )
    }),
  )
}

export class FetchInboxArchive extends Command.Service<FetchInboxArchive>()('inbox/FetchArchive', {
  success: InboxMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return () =>
        api.request('inbox.list', { limit: 100, status: 'done' }).pipe(
          Effect.match({
            onSuccess: page => InboxMessage.LoadedArchive({ page }),
            onFailure: () => InboxMessage.ArchiveFailed(),
          }),
        )
    }),
  )
}

export class SearchInbox extends Command.Service<SearchInbox>()('inbox/Search', {
  args: { query: Schema.String },
  success: InboxMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ query }) =>
        api.request('inbox.list', { limit: 100, status: 'all', query }).pipe(
          Effect.match({
            onSuccess: page => InboxMessage.LoadedSearch({ query, page }),
            onFailure: () => InboxMessage.SearchFailed(),
          }),
        )
    }),
  )
}

export class FetchInboxItem extends Command.Service<FetchInboxItem>()('inbox/FetchItem', {
  args: { id: Schema.Int },
  success: InboxMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id }) =>
        api.request('inbox.get', { id }).pipe(
          Effect.match({
            onSuccess: ({ item }) => InboxMessage.LoadedRemoteItem({ id, item }),
            onFailure: err => InboxMessage.RemoteItemFailed({ id, error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class MarkInboxRead extends Command.Service<MarkInboxRead>()('inbox/MarkRead', {
  args: { id: Schema.Int },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id }) => api.request('inbox.read', { id }).pipe(Effect.ignore)
    }),
  )
}

export class MarkAllInboxRead extends Command.Service<MarkAllInboxRead>()('inbox/MarkAllRead', {}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const toaster = yield* Toaster
      return () =>
        api.request('inbox.readAll', {}).pipe(
          Effect.catch(err => notifyError(toaster, formatApiError(err))),
          Effect.asVoid,
        )
    }),
  )
}

export class ReopenInboxItem extends Command.Service<ReopenInboxItem>()('inbox/Reopen', {
  args: { id: Schema.Int },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id }) => api.request('inbox.reopen', { id }).pipe(Effect.ignore)
    }),
  )
}

export class SendInboxFollowUp extends Command.Service<SendInboxFollowUp>()('inbox/SendFollowUp', {
  args: { quoteId: Schema.Int, text: Schema.String },
  success: InboxMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ quoteId, text }) =>
        Effect.gen(function* () {
          yield* api.request('chat.send', { text, quoteId })
          const page = yield* api.request('inbox.list', { limit: 50 })
          return InboxMessage.FollowUpSent({ quoteId, page })
        }).pipe(
          Effect.catch(err =>
            Effect.succeed(InboxMessage.FollowUpFailed({ error: formatApiError(err) })),
          ),
        )
    }),
  )
}

const DebounceSearch = Command.make(
  'inbox/DebounceSearch',
  { args: { query: Schema.String }, mode: 'switch' },
  ({ query }) =>
    Effect.sleep(Duration.millis(200)).pipe(Effect.as(InboxMessage.DebouncedQuery({ query }))),
)

export const InboxPage = Html.component({
  name: 'InboxPage',
  props: Schema.Struct({
    selectedId: Schema.optional(Schema.Int),
  }),
  model: Schema.Struct({
    status: Schema.Literals(['loading', 'ready', 'error']),
    loadError: Schema.NullOr(Schema.String),
    openItems: Schema.Array(InboxItem),
    hasMore: Schema.Boolean,
    loadingOlder: Schema.Boolean,
    unreadCount: Schema.Int,
    archiveItems: Schema.Array(InboxItem),
    archiveLoaded: Schema.Boolean,
    archiveLoading: Schema.Boolean,
    searchQuery: Schema.String,
    activeSearchQuery: Schema.String,
    searchItems: Schema.Array(InboxItem),
    searchLoading: Schema.Boolean,
    filter: InboxFilter,
    showArchive: Schema.Boolean,
    remoteId: Schema.NullOr(Schema.Int),
    remoteStatus: Schema.Literals(['idle', 'loading', 'ready', 'error']),
    remoteItem: Schema.NullOr(InboxItem),
    remoteError: Schema.NullOr(Schema.String),
    followUpText: Schema.String,
    followUpSending: Schema.Boolean,
    followUpError: Schema.NullOr(Schema.String),
    lastRepliedId: Schema.NullOr(Schema.Int),
  }),
  message: InboxMessage,
}).make({
  init: $ => {
    const base = $.set({
      status: 'loading',
      loadError: null,
      openItems: [],
      hasMore: false,
      loadingOlder: false,
      unreadCount: 0,
      archiveItems: [],
      archiveLoaded: false,
      archiveLoading: false,
      searchQuery: '',
      activeSearchQuery: '',
      searchItems: [],
      searchLoading: false,
      filter: 'all',
      showArchive: false,
      remoteId: $.props.selectedId ?? null,
      remoteStatus: $.props.selectedId !== undefined ? 'loading' : 'idle',
      remoteItem: null,
      remoteError: null,
      followUpText: '',
      followUpSending: false,
      followUpError: null,
      lastRepliedId: null,
    })
    return $.props.selectedId !== undefined
      ? base.run(FetchInboxOpen.make(), FetchInboxItem.make({ id: $.props.selectedId }))
      : base.run(FetchInboxOpen.make())
  },
  onPropsChange: (next, prev) =>
    prev.selectedId !== next.selectedId
      ? InboxMessage.SelectedIdChanged({ id: next.selectedId ?? null })
      : undefined,
  subscriptions: () => [changeSubscription('inbox', InboxMessage.RefreshRequested())],
  update: {
    SelectedIdChanged: ($, { id }) => {
      if (id === null) {
        return $.evolve({
          remoteId: null,
          remoteStatus: 'idle',
          remoteItem: null,
          remoteError: null,
          followUpText: '',
          followUpError: null,
        })
      }
      const local =
        $.model.openItems.find(i => i.id === id) ??
        $.model.archiveItems.find(i => i.id === id) ??
        $.model.searchItems.find(i => i.id === id) ??
        null
      if (local !== null) {
        return $.evolve({
          remoteId: id,
          remoteStatus: 'ready',
          remoteItem: local,
          remoteError: null,
          followUpText: '',
          followUpError: null,
        })
      }
      return $.evolve({
        remoteId: id,
        remoteStatus: 'loading',
        remoteItem: null,
        remoteError: null,
        followUpText: '',
        followUpError: null,
      }).run(FetchInboxItem.make({ id }))
    },
    LoadedOpen: ($, { page }) => {
      const merged =
        $.model.status === 'ready'
          ? mergeLatest($.model.openItems, page)
          : { items: page.items, hasMore: page.hasMore }
      return $.evolve({
        status: 'ready',
        loadError: null,
        openItems: merged.items,
        hasMore: merged.hasMore,
        unreadCount: page.unreadCount,
      })
    },
    LoadOpenFailed: ($, { error }) =>
      $.model.status === 'ready' ? $.model : $.evolve({ status: 'error', loadError: error }),
    RefreshRequested: $ =>
      $.run(
        FetchInboxOpen.make(),
        ...($.model.showArchive || $.model.archiveLoaded ? [FetchInboxArchive.make()] : []),
        ...($.model.activeSearchQuery.trim() !== ''
          ? [SearchInbox.make({ query: $.model.activeSearchQuery.trim() })]
          : []),
        ...($.props.selectedId !== undefined
          ? [FetchInboxItem.make({ id: $.props.selectedId })]
          : []),
      ),
    ClickedLoadOlder: $ => {
      if ($.model.loadingOlder || !$.model.hasMore || $.model.openItems.length === 0) return $.model
      const before = $.model.openItems.at(-1)?.id ?? 0
      return $.evolve({ loadingOlder: true }).run(FetchInboxOlder.make({ before }))
    },
    LoadedOlder: ($, { page }) =>
      $.evolve({
        loadingOlder: false,
        openItems: [...$.model.openItems, ...page.items],
        hasMore: page.hasMore,
        unreadCount: page.unreadCount,
      }),
    LoadOlderFailed: $ => $.evolve({ loadingOlder: false }),
    LoadedArchive: ($, { page }) =>
      $.evolve({
        archiveItems: page.items,
        archiveLoaded: true,
        archiveLoading: false,
      }),
    ArchiveFailed: $ => $.evolve({ archiveLoading: false }),
    LoadedSearch: ($, { query, page }) =>
      query === $.model.activeSearchQuery
        ? $.evolve({ searchItems: page.items, searchLoading: false })
        : $.model,
    SearchFailed: $ => $.evolve({ searchLoading: false }),
    LoadedRemoteItem: ($, { id, item }) =>
      $.props.selectedId === id
        ? $.evolve({ remoteId: id, remoteStatus: 'ready', remoteItem: item, remoteError: null })
        : $.model,
    RemoteItemFailed: ($, { id, error }) =>
      $.props.selectedId === id
        ? $.evolve({ remoteId: id, remoteStatus: 'error', remoteError: error })
        : $.model,
    RetryRemote: ($, { id }) =>
      $.evolve({ remoteStatus: 'loading', remoteError: null }).run(FetchInboxItem.make({ id })),
    ChangedFilter: ($, { filter }) => $.evolve({ filter }),
    ToggledArchive: $ => {
      const nextShow = !$.model.showArchive
      if (nextShow && !$.model.archiveLoaded) {
        return $.evolve({ showArchive: true, archiveLoading: true }).run(FetchInboxArchive.make())
      }
      return $.evolve({ showArchive: nextShow })
    },
    UpdatedQuery: ($, { value }) => {
      const trimmed = value.trim()
      if (trimmed === '') {
        return $.evolve({
          searchQuery: value,
          activeSearchQuery: '',
          searchItems: [],
          searchLoading: false,
        })
      }
      return $.evolve({ searchQuery: value, searchLoading: true }).run(
        DebounceSearch.make({ query: trimmed }),
      )
    },
    DebouncedQuery: ($, { query }) => {
      if (query !== $.model.searchQuery.trim()) return $.model
      return $.evolve({ activeSearchQuery: query, searchLoading: true }).run(
        SearchInbox.make({ query }),
      )
    },
    MarkedDone: ($, { id }) => {
      const nextOpen = $.model.openItems.filter(item => item.id !== id)
      const removed = nextOpen.length !== $.model.openItems.length
      const next = $.evolve({
        openItems: nextOpen,
        unreadCount: removed ? Math.max(0, $.model.unreadCount - 1) : $.model.unreadCount,
        remoteItem:
          $.model.remoteItem && $.model.remoteItem.id === id
            ? { ...$.model.remoteItem, readAt: Math.floor(Date.now() / 1000), archived: true }
            : $.model.remoteItem,
      }).run(MarkInboxRead.make({ id }))
      if ($.props.selectedId === id && !$.model.showArchive && $.model.activeSearchQuery === '') {
        const nextId = nextIdAfterDone($.model.openItems, id)
        return next.run(
          (nextId !== null
            ? AppNavigation.InboxItem.replace({ params: { id: String(nextId) } })
            : AppNavigation.Inbox.replace()
          ).pipe(Command.asNoop),
        )
      }
      return next
    },
    ReopenedItem: ($, { id }) => {
      const nextArchive = $.model.archiveItems.filter(item => item.id !== id)
      return $.evolve({
        archiveItems: nextArchive,
        remoteItem:
          $.model.remoteItem && $.model.remoteItem.id === id
            ? { ...$.model.remoteItem, readAt: null, archived: false }
            : $.model.remoteItem,
      }).run(ReopenInboxItem.make({ id }), FetchInboxOpen.make())
    },
    ClickedMarkAllDone: $ => {
      if ($.model.unreadCount === 0 && $.model.openItems.length === 0) return $.model
      const next = $.evolve({ openItems: [], hasMore: false, unreadCount: 0 }).run(
        MarkAllInboxRead.make(),
      )
      if ($.props.selectedId !== undefined) {
        return next.run(AppNavigation.Inbox.replace().pipe(Command.asNoop))
      }
      return next
    },
    UpdatedFollowUp: ($, { value }) =>
      $.evolve({
        followUpText: value,
        followUpError: $.model.followUpError !== null ? null : $.model.followUpError,
      }),
    SubmittedFollowUp: $ => {
      const id = $.props.selectedId
      const text = $.model.followUpText.trim()
      if (id === undefined || text === '' || $.model.followUpSending) return $.model
      return $.evolve({ followUpSending: true, followUpError: null }).run(
        SendInboxFollowUp.make({ quoteId: id, text }),
      )
    },
    FollowUpSent: ($, { quoteId, page }) => {
      const merged = mergeLatest($.model.openItems, page)
      return $.evolve({
        openItems: merged.items,
        hasMore: merged.hasMore,
        unreadCount: page.unreadCount,
        followUpText: '',
        followUpSending: false,
        followUpError: null,
        lastRepliedId: quoteId,
      })
    },
    FollowUpFailed: ($, { error }) => $.evolve({ followUpSending: false, followUpError: error }),
    ClosedDetail: $ => $.run(AppNavigation.Inbox.push().pipe(Command.asNoop)),
    OpenedThreadInChat: ($, { id }) =>
      $.run(AppNavigation.Thread.push({ params: { threadId: String(id) } }).pipe(Command.asNoop)),
  },
  view: (h, model) => {
    if (model.status === 'loading') {
      return h.div.class('m-auto').children(EmptyLine(h, 'Loading…'))
    }
    if (model.status === 'error') {
      return h.div
        .class('m-auto p-6')
        .children(
          PageError(h, model.loadError ?? 'Failed to load inbox', InboxMessage.RefreshRequested()),
        )
    }

    const selectedId = h.props.selectedId
    const selectedItem = resolveSelectedItem(model, selectedId)

    return h.div
      .class('linear-canvas flex min-h-0 min-w-0 flex-1 overflow-hidden md:my-2 md:mr-2')
      .children(
        renderInboxSidebar(h, model, selectedId),
        renderInboxDetailPane(h, model, selectedId, selectedItem),
      )
  },
})

function resolveSelectedItem(
  model: {
    readonly openItems: ReadonlyArray<InboxItem>
    readonly archiveItems: ReadonlyArray<InboxItem>
    readonly searchItems: ReadonlyArray<InboxItem>
    readonly remoteId: number | null
    readonly remoteItem: InboxItem | null
  },
  selectedId: number | undefined,
): InboxItem | null {
  if (selectedId === undefined) return null
  return (
    model.openItems.find(i => i.id === selectedId) ??
    model.archiveItems.find(i => i.id === selectedId) ??
    model.searchItems.find(i => i.id === selectedId) ??
    (model.remoteId === selectedId ? model.remoteItem : null)
  )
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
        ? h.div
            .class(
              'flex flex-1 flex-col items-center justify-center px-6 py-16 text-[13px] text-muted-foreground',
            )
            .children('Loading…')
        : opts.visibleItems.length === 0
          ? h.div
              .class(
                'flex flex-1 flex-col items-center justify-center gap-2 px-6 py-16 text-center text-[13px] text-muted-foreground',
              )
              .children(
                InboxIcon(h, { className: 'size-5 opacity-50', strokeWidth: 1.5 }),
                h.p.children(emptyLabelFor(opts.filter, opts.showArchive, opts.searching)),
              )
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

function renderInboxSidebarHeader(
  h: Html.H<typeof InboxMessage.Type>,
  showArchive: boolean,
  hasOpenItems: boolean,
) {
  return h.header
    .class(
      'flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-border/70 px-4 md:h-[44px] md:border-b-0 md:px-3.5',
    )
    .children(
      h.h1
        .class(
          'text-[17px] font-semibold tracking-[-0.01em] text-foreground md:text-[14px] md:font-medium',
        )
        .children(showArchive ? 'Archived' : 'Inbox'),
      h.div.class('flex items-center gap-0.5').children(
        TipButton(h, {
          key: 'toggle-archive',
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
              key: 'mark-all-done',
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
      ),
    )
}

function renderInboxSearchBar(h: Html.H<typeof InboxMessage.Type>, searchQuery: string) {
  return h.div.class('shrink-0 px-3 pt-2 pb-1.5 md:px-2.5 md:pt-0 md:pb-1.5').children(
    h.div.class('relative flex items-center').children(
      SearchIcon(h, {
        className: 'pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground',
      }),
      h.input
        .attrs({
          type: 'search',
          'aria-label': 'Search inbox and archive',
          placeholder: 'Search inbox & archive…',
        })
        .value(searchQuery)
        .class(
          cn(
            'h-9 w-full rounded-[10px] border border-border/70 bg-background pr-7 pl-8 text-[14px] text-foreground placeholder:text-muted-foreground/80 md:h-7 md:rounded-[7px] md:text-xs',
            focusRingClassName,
          ),
        )
        .on('input', ({ value }) => InboxMessage.UpdatedQuery({ value })),
      searchQuery !== ''
        ? h.button
            .attrs({ type: 'button', 'aria-label': 'Clear search' })
            .class(
              'absolute right-1.5 grid size-5 place-items-center rounded text-muted-foreground hover:text-foreground',
            )
            .on('click', InboxMessage.UpdatedQuery({ value: '' }))
            .children(XIcon(h, { className: 'size-3.5' }))
        : null,
    ),
  )
}

function renderInboxSidebar(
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
        'flex min-h-0 flex-col bg-background md:w-[310px] md:shrink-0 md:border-r md:border-border/70 md:bg-transparent',
        selectedId !== undefined ? 'hidden md:flex' : 'flex-1 md:flex-none',
      ),
    )
    .children(
      renderInboxSidebarHeader(h, model.showArchive, model.openItems.length > 0),
      renderInboxSearchBar(h, model.searchQuery),
      h.div
        .attrs({ role: 'tablist', 'aria-label': 'Filter inbox' })
        .class(
          'flex shrink-0 items-center gap-1 border-b border-border/60 px-3 pt-2 pb-2.5 md:border-b-0 md:px-2.5 md:pt-0 md:pb-1.5',
        )
        .children(
          filterOptions.map(option => {
            const active = model.filter === option.id
            const count = counts[option.id]
            return h.button
              .key(option.id)
              .attrs({
                type: 'button',
                role: 'tab',
                'aria-selected': active ? 'true' : 'false',
              })
              .class(
                cn(
                  'inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition-colors md:h-7 md:rounded-[7px] md:px-2 md:text-xs',
                  focusRingClassName,
                  active
                    ? 'bg-nav-active text-foreground'
                    : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                ),
              )
              .on('click', InboxMessage.ChangedFilter({ filter: option.id }))
              .children(
                h.span.children(option.label),
                count > 0
                  ? h.span
                      .class(
                        cn(
                          'text-[11px] tabular-nums',
                          active ? 'text-foreground/75' : 'text-muted-foreground/70',
                        ),
                      )
                      .children(String(count))
                  : null,
              )
          }),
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

function renderInboxDetailPane(
  h: Html.H<typeof InboxMessage.Type>,
  model: {
    readonly remoteStatus: 'idle' | 'loading' | 'ready' | 'error'
    readonly remoteError: string | null
    readonly followUpText: string
    readonly followUpSending: boolean
    readonly followUpError: string | null
    readonly lastRepliedId: number | null
  },
  selectedId: number | undefined,
  selectedItem: InboxItem | null,
) {
  let body
  if (selectedId === undefined) {
    body = h.div
      .class(
        'm-auto flex flex-col items-center gap-2 px-6 text-center text-[13px] text-muted-foreground',
      )
      .children(
        InboxIcon(h, { className: 'size-5 opacity-45', strokeWidth: 1.5 }),
        h.p.children('Select an item to read'),
      )
  } else if (selectedItem !== null) {
    body =
      selectedItem.kind === 'thread'
        ? ThreadPane(h, {
            key: `inbox-thread-${selectedItem.id}`,
            props: {
              threadId: selectedItem.id,
              variant: 'inbox',
              archived: Boolean(selectedItem.archived),
              showOpenInChat: true,
              showMarkDone: true,
              showReopen: true,
            },
            onEmit: {
              Closed: () => InboxMessage.ClosedDetail(),
              OpenedInChat: () => InboxMessage.OpenedThreadInChat({ id: selectedItem.id }),
              MarkedDone: () => InboxMessage.MarkedDone({ id: selectedItem.id }),
              Reopened: () => InboxMessage.ReopenedItem({ id: selectedItem.id }),
            },
          })
        : renderNotificationDetail(h, selectedItem, model)
  } else if (model.remoteStatus === 'error') {
    body = h.div
      .class('m-auto p-6')
      .children(
        PageError(
          h,
          model.remoteError ?? 'Failed to load notification',
          InboxMessage.RetryRemote({ id: selectedId }),
        ),
      )
  } else if (model.remoteStatus === 'loading') {
    body = h.div.class('m-auto').children(EmptyLine(h, 'Loading…'))
  } else {
    body = h.div
      .class('m-auto px-6 text-sm text-muted-foreground')
      .children('Notification not found.')
  }

  return h.div
    .class(
      cn(
        'flex min-h-0 min-w-0 flex-1 flex-col bg-background',
        selectedId === undefined ? 'hidden md:flex' : 'flex',
      ),
    )
    .children(body)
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
  const isReadThread = isThread && (item.unreadCount ?? 0) === 0
  const isArchived = Boolean(item.archived)
  const highlighted = isThread && !isReadThread
  const mutedTitle = isReadThread || isArchived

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
                        'text-[16px] leading-[22px] break-words [overflow-wrap:anywhere] md:text-[13px] md:leading-[18px]',
                        mutedTitle
                          ? 'font-normal text-foreground/80'
                          : 'font-semibold text-foreground md:font-medium',
                        title ? 'truncate' : 'line-clamp-2',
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
                      'mt-1 line-clamp-2 text-[14px] leading-[20px] text-muted-foreground md:mt-0.5 md:line-clamp-1 md:text-[12px] md:leading-[16px]',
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

function renderNotificationFollowUpStatus(
  h: Html.H<typeof InboxMessage.Type>,
  followUpError: string | null,
  justReplied: boolean,
) {
  if (followUpError === null && !justReplied) return null
  return h.div
    .class(
      'mb-1.5 flex items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-1.5 text-[14px] shadow-[var(--shadow-card)] md:px-2 md:py-1 md:text-xs',
    )
    .children(
      followUpError !== null
        ? h.p.attrs({ role: 'alert' }).class('truncate text-destructive').children(followUpError)
        : h.div
            .class('contents')
            .children(
              h.span.class('text-muted-foreground').children('Follow-up sent to chat.'),
              h.a
                .attrs({ href: AppRoute.Chat.href() })
                .class('font-medium text-primary underline underline-offset-2')
                .children('Open chat'),
            ),
    )
}

function renderNotificationHeader(h: Html.H<typeof InboxMessage.Type>, item: InboxItem) {
  return h.header
    .class(
      'flex h-[52px] shrink-0 items-center gap-2 border-b border-border/70 px-4 md:h-[44px] md:px-6',
    )
    .children(
      h.a
        .attrs({ href: AppRoute.Inbox.href(), 'aria-label': 'Back to Inbox' })
        .class(
          cn(
            '-ml-2 grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:hidden',
            focusRingClassName,
          ),
        )
        .children(ChevronLeftIcon(h, { className: 'size-5', strokeWidth: 1.75 })),
      h.time
        .class('mr-auto truncate text-[15px] font-medium text-muted-foreground md:text-[12px]')
        .children(formatFullTime(item.createdAt)),
      item.replyCount > 0
        ? h.a
            .attrs({ href: AppRoute.Chat.href() })
            .class(
              cn(
                'inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[14px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:h-7 md:rounded-[7px] md:px-2 md:text-xs',
                focusRingClassName,
              ),
            )
            .children(
              MessageSquareIcon(h, { className: 'size-4 md:size-3.5', strokeWidth: 1.75 }),
              h.span.class('hidden sm:inline').children('View in chat'),
              h.span.class('sm:hidden').children('Chat'),
            )
        : null,
      item.readAt === null
        ? h.button
            .attrs({ type: 'button' })
            .class(
              buttonClass({
                variant: 'outline',
                size: 'sm',
                className:
                  'h-9 rounded-full px-3.5 text-[14px] md:h-7 md:rounded-[7px] md:px-2.5 md:text-xs',
              }),
            )
            .on('click', InboxMessage.MarkedDone({ id: item.id }))
            .children(CheckIcon(h, { className: 'size-4 md:size-3.5', strokeWidth: 1.75 }), 'Done')
        : h.button
            .attrs({ type: 'button' })
            .class(
              buttonClass({
                variant: 'outline',
                size: 'sm',
                className:
                  'h-9 rounded-full px-3.5 text-[14px] md:h-7 md:rounded-[7px] md:px-2.5 md:text-xs',
              }),
            )
            .on('click', InboxMessage.ReopenedItem({ id: item.id }))
            .children(
              RotateCcwIcon(h, { className: 'size-4 md:size-3.5', strokeWidth: 1.75 }),
              'Reopen',
            ),
    )
}

function renderNotificationDetail(
  h: Html.H<typeof InboxMessage.Type>,
  item: InboxItem,
  model: {
    readonly followUpText: string
    readonly followUpSending: boolean
    readonly followUpError: string | null
    readonly lastRepliedId: number | null
  },
) {
  const title = item.title?.trim() || null
  const images = item.images ?? []
  const files = item.files ?? []
  const canSend = model.followUpText.trim() !== '' && !model.followUpSending
  const justReplied = model.lastRepliedId === item.id

  const onComposerEvent = (event: ComposerInputEvent) =>
    event._tag === 'Submitted' ? InboxMessage.SubmittedFollowUp() : Component.noop

  return h.div.class('flex min-h-0 flex-1 flex-col').children(
    renderNotificationHeader(h, item),
    h.div
      .class(
        'scrollbar-gutter-both flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain',
      )
      .children(
        h.div
          .class(
            'mx-auto mb-auto flex w-full max-w-[640px] shrink-0 flex-col gap-4 px-4 pt-5 pb-6 md:px-8 md:pt-6',
          )
          .children(
            title
              ? h.h1
                  .class(
                    'text-[22px] leading-[28px] font-semibold tracking-[-0.02em] text-foreground md:text-[17px] md:leading-snug md:tracking-[-0.015em]',
                  )
                  .children(title)
              : null,
            images.length > 0
              ? ChatImageGallery(h, { key: `inbox-img-${item.id}`, props: { images } })
              : null,
            item.text.trim() !== ''
              ? MarkdownView(
                  h,
                  item.text,
                  'text-[16px] leading-[1.55] break-words [overflow-wrap:anywhere] md:text-[14px] md:leading-[1.6]',
                )
              : null,
            files.length > 0
              ? InboxAttachments(h, { key: `inbox-files-${item.id}`, props: { files } })
              : null,
            item.ui?.component === 'SecretRequest'
              ? h.div
                  .class(
                    'rounded-[10px] border border-border bg-card p-4 shadow-[var(--shadow-card)]',
                  )
                  .children(
                    SecretRequestForm(h, {
                      key: `inbox-secret-${item.id}`,
                      props: {
                        request: item.ui.request,
                        name: item.ui.name,
                        label: item.ui.label,
                      },
                    }),
                  )
              : null,
          ),
      ),
    h.div
      .class(
        'shrink-0 bg-background px-4 pt-2 pb-[calc(0.75rem+var(--mobile-nav-clearance))] md:px-8 md:pt-1 md:pb-2.5',
      )
      .children(
        h.div.class('mx-auto w-full max-w-[640px]').children(
          renderNotificationFollowUpStatus(h, model.followUpError, justReplied),
          h.form
            .class(
              'flex items-end gap-1 rounded-[26px] border border-border bg-card/95 p-1.5 shadow-[var(--shadow-popover)] backdrop-blur-md transition-colors focus-within:border-ring/70 md:rounded-[10px] md:bg-card md:shadow-[var(--shadow-card)] md:backdrop-blur-none',
            )
            .on('submit', InboxMessage.SubmittedFollowUp())
            .children(
              h.textarea
                .attrs({
                  'aria-label': 'Follow up in chat',
                  placeholder: 'Follow up in chat…',
                  rows: '1',
                })
                .value(model.followUpText)
                .class(
                  'block min-h-11 max-h-40 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent px-2.5 py-2.5 text-base leading-[22px] outline-none placeholder:text-[#87888a] md:min-h-0 md:h-7 md:px-2 md:py-[4px] md:text-[13px] md:leading-5',
                )
                .on('input', ({ value }) => InboxMessage.UpdatedFollowUp({ value }))
                .onMount(
                  AttachComposerInput({
                    text: model.followUpText,
                    hasReply: false,
                    focusSeq: 0,
                  }).pipe(Mount.map(onComposerEvent)),
                ),
              h.button
                .attrs({ type: 'submit', 'aria-label': 'Send follow-up' })
                .disabled(!canSend)
                .class(
                  buttonClass({
                    size: 'icon',
                    className: 'size-11 shrink-0 rounded-full md:size-7',
                  }),
                )
                .children(ArrowUpIcon(h, { className: 'size-4 md:size-3.5', strokeWidth: 2 })),
            ),
        ),
      ),
  )
}
