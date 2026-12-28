import { InboxItem, InboxPage as InboxPagePayload } from '@blob-1/contracts'
import { Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Framed, PageError } from '~/components/layout/Page'
import { ListSkeleton } from '~/components/layout/Skeleton'
import {
  afterSending,
  Attached,
  Mention,
  mentionFile,
  mergeFiles,
  uploadedTo,
} from '~/features/webchat/attached'
import { SendMessage } from '~/features/webchat/sendMessage'
import {
  CatchUpOverviewQuery,
  InboxFollowUpsQuery,
  InboxItemQuery,
  InboxListQuery,
  InvalidateQueries,
  queryErrorMessage,
  queryValue,
} from '~/lib/queries'
import { type DisplayableError } from '~/lib/runtime'
import { cn } from '~/lib/utils'
import { AppNavigation, InboxFilter } from '~/routes'
import {
  FetchInboxOlder,
  InboxMessage,
  MarkAllInboxRead,
  MarkInboxRead,
  MarkInboxSeen,
  ReopenInboxItem,
} from './inboxMessages'
import { renderInboxSidebar, renderInboxStrip } from './inboxSidebar'
import { renderInboxDetailPane } from './inboxDetail'

/** Holds the card's place under the title strip until the list has its data. */
const unloadedClassName =
  'linear-canvas flex min-h-0 min-w-0 flex-1 overflow-hidden md:mt-[38px] md:mr-2 md:mb-2'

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
    /** The tab to open with. */
    filter: Schema.optional(InboxFilter),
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
    followUpFiles: Schema.Array(Attached),
    followUpMention: Schema.NullOr(Mention),
    followUpFocusSeq: Schema.Int,
    followUpDragging: Schema.Boolean,
  }),
  message: InboxMessage,
  queries: {
    catchUp: { query: CatchUpOverviewQuery, args: () => ({}) },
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
      filter: $.props.filter ?? ('all' as const),
      showArchive: false,
      followUpText: '',
      followUpSending: false,
      followUpError: null,
      followUpFiles: [],
      followUpMention: null,
      followUpFocusSeq: 0,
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
      const next = $.evolve({
        followUpText: '',
        followUpMention: null,
        followUpError: null,
        followUpFiles: [],
        followUpSending: false,
      })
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
        SendMessage.make({ quoteId: id, text, files }).pipe(
          Command.map(event => InboxMessage.SendingFollowUp({ event })),
        ),
      )
    },
    AddedFollowUpFiles: ($, { files }) =>
      $.evolve({ followUpFiles: current => mergeFiles(current, files) }),
    RemovedFollowUpFile: ($, { index }) =>
      $.evolve({ followUpFiles: current => current.filter((_, i) => i !== index) }),
    DraggingOverFollowUp: ($, { active }) => $.evolve({ followUpDragging: active }),
    IgnoredComposer: $ => $.model,
    MentioningInFollowUp: ($, { mention }) => $.evolve({ followUpMention: mention }),
    MentionedInFollowUp: ($, { file }) => {
      const { text, files } = mentionFile(
        {
          text: $.model.followUpText,
          files: $.model.followUpFiles,
          mention: $.model.followUpMention,
        },
        file,
      )
      return $.evolve({
        followUpText: text,
        followUpFiles: files,
        followUpMention: null,
        followUpFocusSeq: s => s + 1,
      })
    },
    SendingFollowUp: ($, { event }) => {
      if (event._tag === 'Uploaded') {
        return $.evolve({ followUpFiles: files => uploadedTo(files, event.key, event.at) })
      }
      if (event._tag === 'Failed') {
        return $.evolve({ followUpSending: false, followUpError: event.error })
      }
      return $.evolve({
        followUpText: '',
        followUpFiles: files =>
          afterSending({ text: '', files }, { text: '', keys: event.keys }).files,
        followUpSending: false,
        followUpError: null,
      })
    },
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
      return h.div
        .class(unloadedClassName)
        .children(
          h.div
            .class('w-full md:w-[310px] md:border-r md:border-border/70')
            .children(ListSkeleton(h)),
        )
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
          renderInboxSidebar(
            h,
            sidebarModel,
            h.props.selectedId,
            queryValue(h.queries.catchUp)?.unread ?? 0,
          ),
          renderInboxDetailPane(
            h,
            { ...detailModel, followUps, hasItems: sidebarModel.openItems.length > 0 },
            h.props.selectedId,
            selectedItem,
          ),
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
    readonly followUpFiles: ReadonlyArray<Attached>
    readonly followUpMention: Mention | null
    readonly followUpFocusSeq: number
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
      followUpMention: model.followUpMention,
      followUpFocusSeq: model.followUpFocusSeq,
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
