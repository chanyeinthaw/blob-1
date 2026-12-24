import { Api } from '@blob-1/client/api'
import { type ChatMessage, InboxItem, InboxPage as InboxPagePayload } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { HttpClient } from 'effect/http'
import { AsyncResult } from 'effect/reactivity'
import { Command, Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import {
  ArrowUpRightIcon,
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
import { Framed, PageError, focusRingClassName } from '~/components/layout/Page'
import { MarkdownView } from '~/components/ui/Markdown'
import { TipButton } from '~/components/ui/TipButton'
import { buttonClass } from '~/components/ui/styles'
import { ChatImageGallery, mergeFiles } from '~/features/webchat/ChatImages'
import { ChatComposerView, floatingComposerPaddingClass } from '~/features/webchat/ChatParts'
import {
  AttachImageDropZone,
  type ComposerInputEvent,
  type DropZoneEvent,
} from '~/features/webchat/chatMounts'
import { SecretRequestForm } from '~/features/webchat/SecretRequestForm'
import { ThreadPane, uploadChatImage } from '~/features/webchat/ThreadPane'
import {
  ChatUnreadQuery,
  InboxFollowUpsQuery,
  InboxItemQuery,
  InboxListQuery,
  InvalidateQueries,
  queryErrorMessage,
  queryValue,
} from '~/lib/queries'
import { formatApiError, type DisplayableError } from '~/lib/runtime'
import { cn } from '~/lib/utils'
import { AppNavigation, AppRoute } from '~/routes'

import { InboxAttachments } from './InboxAttachments'

/** Holds the card's place under the title strip until the list has its data. */
const unloadedClassName =
  'linear-canvas flex min-h-0 min-w-0 flex-1 overflow-hidden md:mt-[38px] md:mr-2 md:mb-2'

const InboxFilter = Schema.Literals(['all', 'notify', 'thread'])
type InboxFilter = typeof InboxFilter.Type

const filterOptions: ReadonlyArray<{ readonly id: InboxFilter; readonly label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'notify', label: 'Notifications' },
  { id: 'thread', label: 'Threads' },
]

function itemUiLabel(item: InboxItem): string | null {
  return item.ui ? item.ui.label : null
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
  OpenSettled: {},
  ArchiveSettled: {},
  LoadedOlder: { page: InboxPagePayload },
  LoadOlderFailed: {},
  RefreshRequested: {},
  ChangedFilter: { filter: InboxFilter },
  ToggledArchive: {},
  UpdatedQuery: { value: Schema.String },
  ClickedLoadOlder: {},
  MarkedDone: { id: Schema.Int },
  ReopenedItem: { id: Schema.Int },
  ClickedMarkAllDone: {},
  UpdatedFollowUp: { value: Schema.String },
  SubmittedFollowUp: {},
  AddedFollowUpFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  RemovedFollowUpFile: { index: Schema.Int },
  DraggingOverFollowUp: { active: Schema.Boolean },
  IgnoredComposer: {},
  FollowUpSent: { quoteId: Schema.Int },
  FollowUpFailed: { error: Schema.String },
  ClosedDetail: {},
  OpenedThreadInChat: { id: Schema.Int },
  RetryRemote: { id: Schema.Int },
  SelectedIdChanged: {},
})

export class FetchInboxOlder extends Command.Service<FetchInboxOlder>()('inbox/FetchOlder', {
  args: { before: Schema.Int },
  success: InboxMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ before }) =>
        api.request('inbox.list', { before, limit: 50 }).pipe(
          Effect.match({
            onSuccess: page => InboxMessage.LoadedOlder({ page }),
            onFailure: () => InboxMessage.LoadOlderFailed(),
          }),
        )
    }),
  )
}

export class MarkInboxSeen extends Command.Service<MarkInboxSeen>()('inbox/MarkSeen', {
  args: { id: Schema.Int, unread: Schema.Boolean },
  invalidates: () => [InboxListQuery, InboxItemQuery, ChatUnreadQuery],
  optimistic: ({ id, unread }) => [
    InboxListQuery.patchAll(page => ({
      ...page,
      items: page.items.map(item =>
        item.id === id ? { ...item, readAt: item.readAt ?? item.createdAt, unreadCount: 0 } : item,
      ),
      unreadCount: Math.max(0, page.unreadCount - (unread ? 1 : 0)),
    })),
    ChatUnreadQuery.patch({}, summary => ({
      ...summary,
      inboxUnread: Math.max(0, summary.inboxUnread - (unread ? 1 : 0)),
    })),
  ],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id }) => api.request('inbox.seen', { id }).pipe(Effect.ignore)
    }),
  )
}

export class MarkInboxRead extends Command.Service<MarkInboxRead>()('inbox/MarkRead', {
  args: { id: Schema.Int },
  invalidates: () => [InboxListQuery, InboxItemQuery, ChatUnreadQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id }) => api.request('inbox.read', { id }).pipe(Effect.ignore)
    }),
  )
}

export class MarkAllInboxRead extends Command.Service<MarkAllInboxRead>()('inbox/MarkAllRead', {
  invalidates: () => [InboxListQuery, InboxItemQuery, ChatUnreadQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return () => api.request('inbox.readAll', {}).pipe(Effect.ignore)
    }),
  )
}

export class ReopenInboxItem extends Command.Service<ReopenInboxItem>()('inbox/Reopen', {
  args: { id: Schema.Int },
  invalidates: () => [InboxListQuery, InboxItemQuery, ChatUnreadQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id }) => api.request('inbox.reopen', { id }).pipe(Effect.ignore)
    }),
  )
}

export class SendInboxFollowUp extends Command.Service<SendInboxFollowUp>()('inbox/SendFollowUp', {
  args: {
    quoteId: Schema.Int,
    text: Schema.String,
    files: Schema.Array(Schema.instanceOf(File)),
  },
  success: InboxMessage,
  invalidates: () => [InboxListQuery, InboxItemQuery, InboxFollowUpsQuery, ChatUnreadQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const http = yield* HttpClient.HttpClient
      return ({ quoteId, text, files }) =>
        Effect.gen(function* () {
          const images = yield* Effect.forEach(files, uploadChatImage, { concurrency: 2 }).pipe(
            Effect.provideService(HttpClient.HttpClient, http),
          )
          yield* api.request('chat.send', { text, images: [...new Set(images)], quoteId })
          return InboxMessage.FollowUpSent({ quoteId })
        }).pipe(
          Effect.catch(err =>
            Effect.succeed(InboxMessage.FollowUpFailed({ error: formatApiError(err) })),
          ),
        )
    }),
  )
}

interface OptimisticOpenItems {
  readonly items: ReadonlyArray<InboxItem>
  readonly hasMore: boolean
}

function applyOptimisticOpen(
  openPage: InboxPagePayload,
  olderItems: ReadonlyArray<InboxItem>,
  olderHasMore: boolean | null,
  doneIds: ReadonlyArray<number>,
  allDone: boolean,
): OptimisticOpenItems {
  if (allDone) return { items: [], hasMore: false }
  const merged =
    olderItems.length > 0
      ? mergeLatest(olderItems, openPage)
      : { items: openPage.items, hasMore: openPage.hasMore }
  const items =
    doneIds.length > 0 ? merged.items.filter(i => !doneIds.includes(i.id)) : merged.items
  return {
    items,
    hasMore: olderHasMore !== null ? olderHasMore : merged.hasMore,
  }
}

export const InboxPage = Html.component({
  name: 'InboxPage',
  props: Schema.Struct({
    selectedId: Schema.optional(Schema.Int),
  }),
  model: Schema.Struct({
    olderItems: Schema.Array(InboxItem),
    olderHasMore: Schema.NullOr(Schema.Boolean),
    loadingOlder: Schema.Boolean,
    optimisticDoneIds: Schema.Array(Schema.Int),
    optimisticAllDone: Schema.Boolean,
    optimisticReopenedIds: Schema.Array(Schema.Int),
    searchQuery: Schema.String,
    filter: InboxFilter,
    showArchive: Schema.Boolean,
    followUpText: Schema.String,
    followUpSending: Schema.Boolean,
    followUpError: Schema.NullOr(Schema.String),
    followUpFiles: Schema.Array(Schema.instanceOf(File)),
    followUpDragging: Schema.Boolean,
  }),
  message: InboxMessage,
  queries: {
    followUps: {
      query: InboxFollowUpsQuery,
      args: ({ props }) => (props.selectedId === undefined ? undefined : { id: props.selectedId }),
    },
    open: {
      query: InboxListQuery,
      args: () => ({ limit: 50 }),
      onChange: result =>
        AsyncResult.isSuccess(result) && !result.waiting ? InboxMessage.OpenSettled() : undefined,
    },
    archive: {
      query: InboxListQuery,
      args: ({ model }) =>
        model.showArchive ? { limit: 100, status: 'done' as const } : undefined,
      onChange: result =>
        AsyncResult.isSuccess(result) && !result.waiting
          ? InboxMessage.ArchiveSettled()
          : undefined,
    },
    search: {
      query: InboxListQuery,
      args: ({ model }) => {
        const q = model.searchQuery.trim()
        return q !== '' ? { limit: 100, status: 'all' as const, query: q } : undefined
      },
      debounce: '200 millis',
    },
    remoteItem: {
      query: InboxItemQuery,
      args: ({ props, queries }) => {
        const id = props.selectedId
        if (id === undefined) return undefined
        const inOpen =
          AsyncResult.isSuccess(queries.open) && queries.open.value.items.some(i => i.id === id)
        const inArchive =
          AsyncResult.isSuccess(queries.archive) &&
          queries.archive.value.items.some(i => i.id === id)
        const inSearch =
          AsyncResult.isSuccess(queries.search) && queries.search.value.items.some(i => i.id === id)
        return inOpen || inArchive || inSearch ? undefined : { id }
      },
    },
  },
}).make({
  init: $ => {
    const initial = $.set({
      olderItems: [],
      olderHasMore: null,
      loadingOlder: false,
      optimisticDoneIds: [],
      optimisticAllDone: false,
      optimisticReopenedIds: [],
      searchQuery: '',
      filter: 'all' as const,
      showArchive: false,
      followUpText: '',
      followUpSending: false,
      followUpError: null,
      followUpFiles: [],
      followUpDragging: false,
    })
    return $.props.selectedId === undefined
      ? initial
      : initial.run(
          MarkInboxSeen.make({ id: $.props.selectedId, unread: false }).pipe(Command.asNoop),
        )
  },
  onPropsChange: (next, prev) =>
    prev.selectedId !== next.selectedId ? InboxMessage.SelectedIdChanged() : undefined,
  update: {
    SelectedIdChanged: $ => {
      const next = $.evolve({ followUpText: '', followUpError: null, followUpFiles: [] })
      const id = $.props.selectedId
      if (id === undefined) return next
      const selected = queryValue($.queries.open)?.items.find(item => item.id === id)
      return next.run(
        MarkInboxSeen.make({ id, unread: selected?.readAt === null }).pipe(Command.asNoop),
      )
    },
    OpenSettled: $ =>
      $.model.optimisticDoneIds.length > 0 || $.model.optimisticAllDone
        ? $.evolve({ optimisticDoneIds: [], optimisticAllDone: false })
        : $.model,
    ArchiveSettled: $ =>
      $.model.optimisticReopenedIds.length > 0 ? $.evolve({ optimisticReopenedIds: [] }) : $.model,
    RefreshRequested: $ => $.run(InvalidateQueries.make({ keys: ['inbox'] }).pipe(Command.asNoop)),
    ClickedLoadOlder: $ => {
      if ($.model.loadingOlder || !AsyncResult.isSuccess($.queries.open)) return $.model
      const { items, hasMore } = applyOptimisticOpen(
        $.queries.open.value,
        $.model.olderItems,
        $.model.olderHasMore,
        $.model.optimisticDoneIds,
        $.model.optimisticAllDone,
      )
      if (!hasMore || items.length === 0) return $.model
      const before = items.at(-1)?.id ?? 0
      return $.evolve({ loadingOlder: true }).run(FetchInboxOlder.make({ before }))
    },
    LoadedOlder: ($, { page }) =>
      $.evolve({
        loadingOlder: false,
        olderItems: prev => [...prev, ...page.items],
        olderHasMore: page.hasMore,
      }),
    LoadOlderFailed: $ => $.evolve({ loadingOlder: false }),
    RetryRemote: $ => $.run(InvalidateQueries.make({ keys: ['inbox'] }).pipe(Command.asNoop)),
    ChangedFilter: ($, { filter }) => $.evolve({ filter }),
    ToggledArchive: $ => $.evolve({ showArchive: prev => !prev }),
    UpdatedQuery: ($, { value }) => $.evolve({ searchQuery: value }),
    MarkedDone: ($, { id }) => {
      const currentOpen = AsyncResult.isSuccess($.queries.open)
        ? applyOptimisticOpen(
            $.queries.open.value,
            $.model.olderItems,
            $.model.olderHasMore,
            $.model.optimisticDoneIds,
            $.model.optimisticAllDone,
          ).items
        : []
      const next = $.evolve({
        optimisticDoneIds: prev => (prev.includes(id) ? prev : [...prev, id]),
        optimisticReopenedIds: prev => prev.filter(x => x !== id),
      }).run(MarkInboxRead.make({ id }))
      if ($.props.selectedId === id && !$.model.showArchive && $.model.searchQuery.trim() === '') {
        const nextId = nextIdAfterDone(currentOpen, id)
        return next.run(
          (nextId !== null
            ? AppNavigation.InboxItem.replace({ params: { id: String(nextId) } })
            : AppNavigation.Inbox.replace()
          ).pipe(Command.asNoop),
        )
      }
      return next
    },
    ReopenedItem: ($, { id }) =>
      $.evolve({
        optimisticReopenedIds: prev => (prev.includes(id) ? prev : [...prev, id]),
        optimisticDoneIds: prev => prev.filter(x => x !== id),
      }).run(ReopenInboxItem.make({ id })),
    ClickedMarkAllDone: $ => {
      const openCount = AsyncResult.isSuccess($.queries.open)
        ? $.queries.open.value.items.length
        : 0
      if (openCount === 0 && $.model.olderItems.length === 0) return $.model
      const next = $.evolve({
        optimisticAllDone: true,
        olderItems: [],
        olderHasMore: false,
      }).run(MarkAllInboxRead.make())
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
      const files = $.model.followUpFiles
      if (id === undefined || $.model.followUpSending) return $.model
      if (text === '' && files.length === 0) return $.model
      return $.evolve({ followUpSending: true, followUpError: null }).run(
        SendInboxFollowUp.make({ quoteId: id, text, files }),
      )
    },
    AddedFollowUpFiles: ($, { files }) =>
      $.evolve({ followUpFiles: current => mergeFiles(current, files) }),
    RemovedFollowUpFile: ($, { index }) =>
      $.evolve({ followUpFiles: current => current.filter((_, i) => i !== index) }),
    DraggingOverFollowUp: ($, { active }) => $.evolve({ followUpDragging: active }),
    IgnoredComposer: $ => $.model,
    FollowUpSent: $ =>
      $.evolve({
        followUpText: '',
        followUpFiles: [],
        followUpSending: false,
        followUpError: null,
      }),
    FollowUpFailed: ($, { error }) => $.evolve({ followUpSending: false, followUpError: error }),
    ClosedDetail: $ => $.run(AppNavigation.Inbox.push().pipe(Command.asNoop)),
    OpenedThreadInChat: ($, { id }) =>
      $.run(AppNavigation.Thread.push({ params: { threadId: String(id) } }).pipe(Command.asNoop)),
  },
  view: (h, model) => {
    const openResult = h.queries.open
    const openData = queryValue(openResult)
    if (openData === undefined) {
      if (AsyncResult.isFailure(openResult)) {
        return h.div
          .class(cn(unloadedClassName, 'items-center justify-center p-6'))
          .children(
            PageError(
              h,
              queryErrorMessage(openResult, 'Failed to load inbox'),
              InboxMessage.RefreshRequested(),
            ),
          )
      }
      return h.div.class(unloadedClassName)
    }

    const { sidebarModel, detailModel, selectedItem } = buildInboxViewData(
      openData,
      h.queries.archive,
      h.queries.search,
      h.queries.remoteItem,
      model,
      h.props.selectedId,
    )

    const followUps = queryValue(h.queries.followUps)?.messages ?? []

    return Framed(
      h,
      renderInboxStrip(h, model.showArchive, sidebarModel.openItems.length > 0, selectedItem),
      h.div
        .class('flex min-h-0 min-w-0 flex-1')
        .children(
          renderInboxSidebar(h, sidebarModel, h.props.selectedId),
          renderInboxDetailPane(h, { ...detailModel, followUps }, h.props.selectedId, selectedItem),
        ),
    )
  },
})

function applyOptimisticItem(
  item: InboxItem | null,
  doneIds: ReadonlyArray<number>,
  reopenedIds: ReadonlyArray<number>,
): InboxItem | null {
  if (item === null) return null
  if (doneIds.includes(item.id)) {
    return { ...item, readAt: Math.floor(Date.now() / 1000), archived: true }
  }
  if (reopenedIds.includes(item.id)) {
    return { ...item, archived: false }
  }
  return item
}

function buildInboxViewData(
  openPage: InboxPagePayload,
  archiveResult: AsyncResult.AsyncResult<InboxPagePayload, DisplayableError>,
  searchResult: AsyncResult.AsyncResult<InboxPagePayload, DisplayableError>,
  remoteResult: AsyncResult.AsyncResult<{ readonly item: InboxItem | null }, DisplayableError>,
  model: {
    readonly olderItems: ReadonlyArray<InboxItem>
    readonly olderHasMore: boolean | null
    readonly loadingOlder: boolean
    readonly optimisticDoneIds: ReadonlyArray<number>
    readonly optimisticAllDone: boolean
    readonly optimisticReopenedIds: ReadonlyArray<number>
    readonly searchQuery: string
    readonly filter: InboxFilter
    readonly showArchive: boolean
    readonly followUpText: string
    readonly followUpSending: boolean
    readonly followUpError: string | null
    readonly followUpFiles: ReadonlyArray<File>
    readonly followUpDragging: boolean
  },
  selectedId: number | undefined,
) {
  const { items: openItems, hasMore } = applyOptimisticOpen(
    openPage,
    model.olderItems,
    model.olderHasMore,
    model.optimisticDoneIds,
    model.optimisticAllDone,
  )
  const archiveItems = AsyncResult.isSuccess(archiveResult)
    ? archiveResult.value.items.filter(i => !model.optimisticReopenedIds.includes(i.id))
    : []
  const searchItems = AsyncResult.isSuccess(searchResult) ? searchResult.value.items : []
  const remoteItem = applyOptimisticItem(
    AsyncResult.isSuccess(remoteResult) ? remoteResult.value.item : null,
    model.optimisticDoneIds,
    model.optimisticReopenedIds,
  )
  const selectedItem = resolveSelectedItem(
    { openItems, archiveItems, searchItems, remoteId: selectedId ?? null, remoteItem },
    selectedId,
  )
  const remoteStatus =
    selectedId === undefined
      ? ('idle' as const)
      : selectedItem !== null || AsyncResult.isSuccess(remoteResult)
        ? ('ready' as const)
        : AsyncResult.isFailure(remoteResult)
          ? ('error' as const)
          : ('loading' as const)

  return {
    selectedItem,
    sidebarModel: {
      openItems,
      archiveItems,
      archiveLoading: model.showArchive && AsyncResult.isWaiting(archiveResult),
      searchQuery: model.searchQuery,
      searchItems,
      searchLoading: model.searchQuery.trim() !== '' && AsyncResult.isWaiting(searchResult),
      filter: model.filter,
      showArchive: model.showArchive,
      hasMore,
      loadingOlder: model.loadingOlder,
    },
    detailModel: {
      remoteStatus,
      remoteError: AsyncResult.isFailure(remoteResult)
        ? queryErrorMessage(remoteResult, 'Failed to load item')
        : null,
      followUpText: model.followUpText,
      followUpSending: model.followUpSending,
      followUpError: model.followUpError,
      followUpFiles: model.followUpFiles,
      followUpDragging: model.followUpDragging,
    },
  }
}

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
        ? null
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
function renderInboxStrip(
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

const itemActionClassName =
  'h-9 rounded-full px-3.5 text-[14px] md:h-7 md:rounded-[7px] md:px-2.5 md:text-xs'

/** "Done" or "Reopen", and the way to the item's place in chat. */
function renderItemActions(h: Html.H<typeof InboxMessage.Type>, item: InboxItem) {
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

function renderInboxSidebarHeader(
  h: Html.H<typeof InboxMessage.Type>,
  showArchive: boolean,
  hasOpenItems: boolean,
) {
  return h.header
    .class(
      'flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-border/70 px-4 md:hidden',
    )
    .children(
      h.h1
        .class('text-[17px] font-semibold tracking-[-0.01em] text-foreground')
        .children(showArchive ? 'Archived' : 'Inbox'),
      renderInboxListButtons(h, 'list', showArchive, hasOpenItems),
    )
}

function renderInboxSearchBar(h: Html.H<typeof InboxMessage.Type>, searchQuery: string) {
  return h.div.class('shrink-0 px-3 pt-2 pb-1.5 md:px-2.5 md:pt-2.5 md:pb-1.5').children(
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
        'flex min-h-0 min-w-0 flex-col bg-background md:w-[310px] md:shrink-0 md:border-r md:border-border/70 md:bg-transparent',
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
    readonly followUpFiles: ReadonlyArray<File>
    readonly followUpDragging: boolean
    readonly followUps: ReadonlyArray<ChatMessage>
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
    body = null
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
      h.div.class('flex items-center gap-2 md:hidden').children(renderItemActions(h, item)),
    )
}

/** The follow-ups already sent about a notification. */
function renderFollowUps(
  h: Html.H<typeof InboxMessage.Type>,
  messages: ReadonlyArray<ChatMessage>,
) {
  if (messages.length === 0) return null
  return h.ol
    .attrs({ 'aria-label': 'Follow-ups' })
    .class('flex flex-col items-end gap-3')
    .children(
      messages.map(message => {
        const images = message.images ?? []
        return h.li
          .key(String(message.id))
          .class('flex max-w-[88%] flex-col items-end gap-1')
          .children(
            images.length > 0
              ? ChatImageGallery(h, { key: `follow-img-${message.id}`, props: { images } })
              : null,
            message.text.trim() !== ''
              ? h.p
                  .class(
                    'rounded-2xl rounded-br-sm bg-primary px-3.5 py-2 text-[15px] whitespace-pre-wrap text-primary-foreground [overflow-wrap:anywhere] md:text-[13px]',
                  )
                  .children(message.text)
              : null,
            h.time
              .class('px-1 text-[11px] text-muted-foreground/75 tabular-nums')
              .children(formatFullTime(message.createdAt)),
          )
      }),
    )
}

function renderNotificationDetail(
  h: Html.H<typeof InboxMessage.Type>,
  item: InboxItem,
  model: {
    readonly followUpText: string
    readonly followUpSending: boolean
    readonly followUpError: string | null
    readonly followUpFiles: ReadonlyArray<File>
    readonly followUpDragging: boolean
    readonly followUps: ReadonlyArray<ChatMessage>
  },
) {
  const title = item.title?.trim() || null
  const images = item.images ?? []
  const files = item.files ?? []
  return h.div
    .class('relative flex min-h-0 flex-1 flex-col')
    .onMount(AttachImageDropZone().pipe(Mount.map(mapDropEvent)))
    .children(
      model.followUpDragging
        ? h.div
            .class(
              'pointer-events-none absolute inset-2 z-20 grid place-items-center rounded-2xl border-2 border-dashed border-primary bg-background/90 text-sm font-medium',
            )
            .children('Drop images to attach')
        : null,
      renderNotificationHeader(h, item),
      h.div
        .class(
          'scrollbar-gutter-both flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain',
        )
        .children(
          h.div
            .class(
              cn(
                'mx-auto mb-auto flex w-full max-w-[640px] shrink-0 flex-col gap-4 px-4 pt-5 md:px-8 md:pt-6',
                floatingComposerPaddingClass(false, model.followUpFiles.length > 0),
              ),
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
              renderFollowUps(h, model.followUps),
            ),
        ),
      ChatComposerView(h, {
        composerName: 'inbox',
        placeholder: 'Follow up in chat…',
        text: model.followUpText,
        files: model.followUpFiles,
        sending: model.followUpSending,
        typing: false,
        error: model.followUpError,
        replyTo: null,
        focusSeq: 0,
        scrolledUp: false,
        onInput: value => InboxMessage.UpdatedFollowUp({ value }),
        onFilesChosen: picked => InboxMessage.AddedFollowUpFiles({ files: picked }),
        onRemoveFile: index => InboxMessage.RemovedFollowUpFile({ index }),
        onCancelReply: InboxMessage.IgnoredComposer(),
        onSubmit: InboxMessage.SubmittedFollowUp(),
        onComposerEvent: mapComposerEvent,
      }),
    )
}

function mapDropEvent(event: DropZoneEvent) {
  return event._tag === 'Dragging'
    ? InboxMessage.DraggingOverFollowUp({ active: event.active })
    : InboxMessage.AddedFollowUpFiles({ files: event.files })
}

function mapComposerEvent(event: ComposerInputEvent) {
  switch (event._tag) {
    case 'Submitted':
      return InboxMessage.SubmittedFollowUp()
    case 'CancelledReply':
      return InboxMessage.IgnoredComposer()
    case 'PastedFiles':
      return InboxMessage.AddedFollowUpFiles({ files: event.files })
  }
}
