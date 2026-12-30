import { Api } from '@blob-1/client/api'
import { ChatMessage, ChatPage, type SecretCards, StoredFile } from '@blob-1/contracts'
import { Duration, Effect, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { BlobFace, BlobTile } from '~/components/BlobMark'
import { LineIcon } from '~/components/Icon'
import { ChevronRightIcon, MessageSquareIcon, SearchIcon } from '~/components/icons'
import { PageError, TitleStrip, focusRingClassName } from '~/components/layout/Page'
import { ChatSkeleton } from '~/components/layout/Skeleton'
import { PhoneHeader, phoneButtonClass } from '~/components/layout/Phone'
import { buttonClass } from '~/components/ui/styles'
import {
  ChatHistoryQuery,
  InvalidateQueries,
  queryErrorMessage,
  queryValue,
  BrowserAsksQuery,
  MachinesQuery,
  SecretCardsQuery,
} from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'
import { AppNavigation, AppRoute } from '~/routes'

import { hasBrowserCards } from '~/features/browser/BrowserCards'
import { hasMachineCards } from '~/features/machines/MachineCards'
import { afterSending, Attached, Mention, mentionFile, mergeFiles, uploadedTo } from './attached'
import {
  AttachChatScroller,
  AttachDropZone,
  AttachSplitResize,
  type ChatScrollEvent,
  type ComposerInputEvent,
  DEFAULT_CHAT_RATIO,
  type DropZoneEvent,
  type SplitResizeEvent,
} from './chatMounts'
import {
  ChatComposerView,
  MessageBubble,
  PendingChatMessage,
  reconcilePendingMessages,
  NewDivider,
  floatingComposerPaddingClass,
  formatShortTime,
  latestBotId,
} from './ChatParts'
import { retryFor } from './FailedReply'
import { ModelPicker } from './ModelPicker'
import { SearchPanel } from './SearchPanel'
import { SendEvent, SendMessage } from './sendMessage'
import { TasksPanel } from './TasksPanel'
import { MarkChatRead, ThreadPane } from './ThreadPane'

const taskCount = (page: ChatPage): number => page.workingTasks ?? (page.working ? 1 : 0)

const pendingMessage = (seq: number, text: string, afterId: number): PendingChatMessage => ({
  afterId,
  id: -(seq + 1),
  bot: false,
  text,
  createdAt: Math.floor(Date.now() / 1000),
})

function mergeChatMessages(
  older: ReadonlyArray<ChatMessage>,
  latest: ReadonlyArray<ChatMessage>,
  pending: ReadonlyArray<PendingChatMessage>,
): ReadonlyArray<ChatMessage> {
  if (older.length === 0 && pending.length === 0) return latest
  const latestIds = new Set(latest.map(m => m.id))
  const uniqueOlder = older.filter(m => !latestIds.has(m.id))
  return [...uniqueOlder, ...latest, ...reconcilePendingMessages(pending, latest)]
}

/** The part of the chat around a found message, shown instead of the newest messages. */
const FoundPart = Schema.Struct({
  id: Schema.Int,
  messages: Schema.Array(ChatMessage),
  hasEarlier: Schema.Boolean,
  hasLater: Schema.Boolean,
})

/** What the list shows: the part around a found message, or the newest messages. */
function shownPart(
  model: {
    readonly found: typeof FoundPart.Type | null
    readonly olderMessages: ReadonlyArray<ChatMessage>
    readonly olderHasMore: boolean | null
    readonly pendingMessages: ReadonlyArray<PendingChatMessage>
    readonly scrolledUp: boolean
  },
  page: ChatPage,
) {
  const { found } = model
  if (found !== null) {
    return {
      messages: found.messages,
      hasMore: found.hasEarlier,
      hasLater: found.hasLater,
      foundId: found.id,
      scrolledUp: true,
      typingUntil: null,
    }
  }
  return {
    messages: mergeChatMessages(model.olderMessages, page.messages, model.pendingMessages),
    hasMore: model.olderHasMore ?? page.hasMore,
    hasLater: false,
    foundId: null,
    scrolledUp: model.scrolledUp,
    typingUntil: (page.typingThreadId ?? null) === null ? page.typingUntil : null,
  }
}

const WebChatMessage = UiSchema.TaggedEnum({
  ChatSynced: { page: ChatPage, settled: Schema.Boolean },
  RefreshRequested: {},
  LoadedOlder: { page: ChatPage },
  LoadOlderFailed: {},
  Scrolled: { scrolledUp: Schema.Boolean },
  ReachedTop: {},
  ClickedScrollToEnd: {},
  ViewedLatest: { upToId: Schema.Int },
  UpdatedText: { value: Schema.String },
  AddedFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  RemovedFile: { index: Schema.Int },
  SetDragging: { active: Schema.Boolean },
  StartedReply: { message: ChatMessage },
  CancelledReply: {},
  Submitted: {},
  Mentioning: { mention: Schema.NullOr(Mention) },
  Mentioned: { file: StoredFile },
  Sending: { event: SendEvent },
  TypingExpired: {},
  OpenedThread: { id: Schema.Int },
  ClosedThread: {},
  ToggledTasks: {},
  ClosedTasks: {},
  ToggledSearch: {},
  ClosedSearch: {},
  OpenedFound: { message: ChatMessage },
  LinkedToMessage: { id: Schema.Int },
  LoadedFound: { part: FoundPart },
  LoadFoundFailed: { error: Schema.String },
  ClickedLater: {},
  LoadedLater: { page: ChatPage },
  ChangedChatRatio: { ratio: Schema.Finite },
  ChangedResizing: { resizing: Schema.Boolean },
})

export class FetchOlderWebChat extends Command.Service<FetchOlderWebChat>()(
  'webchat/FetchOlderWebChat',
  {
    args: { before: Schema.Int },
    success: WebChatMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ before }) =>
        api.request('chat.history', { before, limit: 60 }).pipe(
          Effect.match({
            onSuccess: page => WebChatMessage.LoadedOlder({ page }),
            onFailure: () => WebChatMessage.LoadOlderFailed(),
          }),
        )
    }),
  )
}

export class FetchFound extends Command.Service<FetchFound>()('webchat/FetchFound', {
  args: { id: Schema.Int },
  success: WebChatMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id }) =>
        Effect.all(
          [
            api.request('chat.history', { before: id + 1, limit: 40 }),
            api.request('chat.history', { after: id, limit: 40 }),
          ],
          { concurrency: 2 },
        ).pipe(
          Effect.match({
            onSuccess: ([earlier, later]) =>
              WebChatMessage.LoadedFound({
                part: {
                  id,
                  messages: [...earlier.messages, ...later.messages],
                  hasEarlier: earlier.hasMore,
                  hasLater: later.hasMore,
                },
              }),
            onFailure: err => WebChatMessage.LoadFoundFailed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class FetchLaterWebChat extends Command.Service<FetchLaterWebChat>()(
  'webchat/FetchLaterWebChat',
  {
    args: { after: Schema.Int },
    success: WebChatMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ after }) =>
        api.request('chat.history', { after, limit: 60 }).pipe(
          Effect.match({
            onSuccess: page => WebChatMessage.LoadedLater({ page }),
            onFailure: err => WebChatMessage.LoadFoundFailed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

const ChatTypingTimeout = Command.make(
  'webchat/ChatTypingTimeout',
  { args: { waitMs: Schema.Finite }, mode: 'switch' },
  ({ waitMs }) =>
    Effect.sleep(Duration.millis(Math.max(50, waitMs + 50))).pipe(
      Effect.as(WebChatMessage.TypingExpired()),
    ),
)

export const WebChatPage = Html.component({
  name: 'WebChatPage',
  props: Schema.Struct({
    threadId: Schema.optional(Schema.Int),
    /** An earlier message to show. */
    messageId: Schema.optional(Schema.Int),
    /** The panel its own address opens, as the phone's menu does. */
    panel: Schema.optional(Schema.Literals(['tasks', 'search'])),
  }),
  model: Schema.Struct({
    olderMessages: Schema.Array(ChatMessage),
    olderHasMore: Schema.NullOr(Schema.Boolean),
    loadingOlder: Schema.Boolean,
    pendingMessages: Schema.Array(PendingChatMessage),
    initialBoundary: Schema.NullOr(Schema.Int),
    typingNow: Schema.Finite,
    scrolledUp: Schema.Boolean,
    scrollToEndSeq: Schema.Int,
    text: Schema.String,
    files: Schema.Array(Attached),
    mention: Schema.NullOr(Mention),
    dragging: Schema.Boolean,
    replyTo: Schema.NullOr(ChatMessage),
    focusSeq: Schema.Int,
    sending: Schema.Boolean,
    sentSeq: Schema.Int,
    lastSubmittedText: Schema.String,
    sendError: Schema.NullOr(Schema.String),
    chatRatio: Schema.Finite,
    resizing: Schema.Boolean,
    tasksOpen: Schema.Boolean,
    searchOpen: Schema.Boolean,
    found: Schema.NullOr(FoundPart),
    loadingLater: Schema.Boolean,
  }),
  message: WebChatMessage,
  queries: {
    chat: {
      query: ChatHistoryQuery,
      args: () => ({ limit: 60 }),
      onChange: result =>
        AsyncResult.isSuccess(result)
          ? WebChatMessage.ChatSynced({ page: result.value, settled: !result.waiting })
          : undefined,
    },
    cards: { query: SecretCardsQuery, args: () => ({}) },
    browser: { query: BrowserAsksQuery, args: () => ({}) },
    machines: { query: MachinesQuery, args: () => ({}) },
  },
}).make({
  init: $ => {
    const initial = $.set({
      olderMessages: [],
      olderHasMore: null,
      loadingOlder: false,
      pendingMessages: [],
      initialBoundary: null,
      typingNow: Date.now() / 1000,
      scrolledUp: false,
      scrollToEndSeq: 0,
      text: '',
      files: [],
      mention: null,
      dragging: false,
      replyTo: null,
      focusSeq: 0,
      sending: false,
      sentSeq: 0,
      lastSubmittedText: '',
      sendError: null,
      chatRatio: DEFAULT_CHAT_RATIO,
      resizing: false,
      tasksOpen: false,
      searchOpen: false,
      found: null,
      loadingLater: false,
    })
    const { messageId } = $.props
    return messageId === undefined ? initial : initial.run(FetchFound.make({ id: messageId }))
  },
  onPropsChange: (next, prev) =>
    next.messageId !== undefined && next.messageId !== prev.messageId
      ? WebChatMessage.LinkedToMessage({ id: next.messageId })
      : undefined,
  update: {
    ChatSynced: ($, { page }) => {
      const typingUntil = (page.typingThreadId ?? null) === null ? page.typingUntil : null
      const now = Date.now() / 1000
      const lastRead = page.lastReadId ?? 0
      const next = $.evolve({
        initialBoundary: b => (b === null ? lastRead : b),
        typingNow: now,
        pendingMessages: prev => reconcilePendingMessages(prev, page.messages),
      })
      if (typingUntil !== null && typingUntil > now) {
        return next.run(ChatTypingTimeout.make({ waitMs: (typingUntil - now) * 1000 }))
      }
      return next
    },
    RefreshRequested: $ => $.run(InvalidateQueries.make({ keys: ['chat'] }).pipe(Command.asNoop)),
    ReachedTop: $ => {
      if ($.model.loadingOlder || !AsyncResult.isSuccess($.queries.chat)) return $.model
      const page = $.queries.chat.value
      if ($.model.found !== null) {
        const first = $.model.found.messages[0]
        if (!$.model.found.hasEarlier || first === undefined) return $.model
        return $.evolve({ loadingOlder: true }).run(FetchOlderWebChat.make({ before: first.id }))
      }
      const hasMore = $.model.olderHasMore !== null ? $.model.olderHasMore : page.hasMore
      const all = mergeChatMessages($.model.olderMessages, page.messages, [])
      if (!hasMore || all.length === 0) return $.model
      const before = all[0]?.id ?? 0
      return $.evolve({ loadingOlder: true }).run(FetchOlderWebChat.make({ before }))
    },
    LoadedOlder: ($, { page }) => {
      const { found } = $.model
      const last = page.messages.at(-1)
      // An answer for the part that was left, or for the newest messages, belongs to the other list.
      if (found !== null && last !== undefined && last.id < (found.messages[0]?.id ?? 0)) {
        return $.evolve({
          loadingOlder: false,
          found: {
            ...found,
            messages: [...page.messages, ...found.messages],
            hasEarlier: page.hasMore,
          },
        })
      }
      if (found !== null) return $.evolve({ loadingOlder: false })
      return $.evolve({
        loadingOlder: false,
        olderMessages: prev => [...page.messages, ...prev],
        olderHasMore: page.hasMore,
      })
    },
    LoadOlderFailed: $ => $.evolve({ loadingOlder: false }),
    Scrolled: ($, { scrolledUp }) => $.evolve({ scrolledUp }),
    // From a found part, the way to the newest message is back to the chat itself.
    ClickedScrollToEnd: $ =>
      $.model.found === null
        ? $.evolve({ scrollToEndSeq: s => s + 1 })
        : $.evolve({ found: null, scrolledUp: false }),
    ViewedLatest: ($, { upToId }) => $.run(MarkChatRead.make({ threadId: null, upToId })),
    UpdatedText: ($, { value }) =>
      $.evolve({ text: value, sendError: $.model.sendError !== null ? null : $.model.sendError }),
    AddedFiles: ($, { files }) => $.evolve({ files: current => mergeFiles(current, files) }),
    RemovedFile: ($, { index }) =>
      $.evolve({ files: current => current.filter((_, i) => i !== index) }),
    SetDragging: ($, { active }) => $.evolve({ dragging: active }),
    StartedReply: ($, { message }) => $.evolve({ replyTo: message, focusSeq: s => s + 1 }),
    CancelledReply: $ => $.evolve({ replyTo: null }),
    Submitted: $ => {
      const text = $.model.text
      const files = $.model.files
      if ($.model.sending || (text.trim() === '' && files.length === 0)) return $.model
      const quoteId = $.model.replyTo?.id
      const pending =
        files.length === 0
          ? [
              ...$.model.pendingMessages,
              pendingMessage(
                $.model.sentSeq,
                text,
                Math.max(
                  0,
                  ...(queryValue($.queries.chat)?.messages ?? []).map(message => message.id),
                ),
              ),
            ]
          : $.model.pendingMessages
      return $.evolve({
        pendingMessages: pending,
        // With files the draft stays until they are uploaded, to show how far they are.
        text: files.length === 0 ? '' : text,
        replyTo: files.length === 0 ? null : $.model.replyTo,
        mention: null,
        found: null,
        sending: true,
        sentSeq: s => s + 1,
        lastSubmittedText: text,
        sendError: null,
      }).run(
        SendMessage.make({ text, files, quoteId }).pipe(
          Command.map(event => WebChatMessage.Sending({ event })),
        ),
      )
    },
    Mentioning: ($, { mention }) => $.evolve({ mention }),
    Mentioned: ($, { file }) => $.evolve({ ...mentionFile($.model, file), focusSeq: s => s + 1 }),
    Sending: ($, { event }) => {
      switch (event._tag) {
        case 'Uploaded':
          return $.evolve({ files: files => uploadedTo(files, event.key, event.at) })
        case 'Sent':
          return $.evolve({
            ...afterSending($.model, { text: $.model.lastSubmittedText, keys: event.keys }),
            replyTo: event.keys.length > 0 ? null : $.model.replyTo,
            sending: false,
            lastSubmittedText: '',
            sendError: null,
          })
        case 'Failed':
          return $.evolve({
            sending: false,
            pendingMessages: [],
            text: $.model.text === '' ? $.model.lastSubmittedText : $.model.text,
            lastSubmittedText: '',
            sendError: event.error,
          })
      }
    },
    TypingExpired: $ => $.evolve({ typingNow: Date.now() / 1000 }),
    OpenedThread: ($, { id }) =>
      $.evolve({ tasksOpen: false, searchOpen: false }).run(
        AppNavigation.Thread.push({ params: { threadId: String(id) } }).pipe(Command.asNoop),
      ),
    // The panel takes the thread's place, so opening it closes the thread.
    ToggledTasks: $ => {
      if ($.props.panel === 'tasks') return $.run(AppNavigation.Chat.push().pipe(Command.asNoop))
      if ($.model.tasksOpen) return $.evolve({ tasksOpen: false })
      const next = $.evolve({ tasksOpen: true, searchOpen: false })
      return $.props.threadId === undefined
        ? next
        : next.run(AppNavigation.Chat.push().pipe(Command.asNoop))
    },
    ToggledSearch: $ => {
      if ($.props.panel === 'search') return $.run(AppNavigation.Chat.push().pipe(Command.asNoop))
      if ($.model.searchOpen) return $.evolve({ searchOpen: false })
      const next = $.evolve({ searchOpen: true, tasksOpen: false })
      return $.props.threadId === undefined
        ? next
        : next.run(AppNavigation.Chat.push().pipe(Command.asNoop))
    },
    ClosedSearch: $ => {
      const next = $.evolve({ searchOpen: false })
      return $.props.panel === undefined
        ? next
        : next.run(AppNavigation.Chat.push().pipe(Command.asNoop))
    },
    // On a phone the panel covers the chat, so it makes way for what was found.
    OpenedFound: ($, { message }) => {
      const next = $.evolve({
        searchOpen: !window.matchMedia('(max-width: 767px)').matches,
        sendError: null,
      })
      const threadId = message.threadId ?? null
      const fetch = FetchFound.make({ id: message.id })
      if (threadId === null && $.props.panel !== undefined) {
        return next.run(fetch, AppNavigation.Chat.push().pipe(Command.asNoop))
      }
      return threadId === null
        ? next.run(fetch)
        : next.run(
            AppNavigation.Thread.push({ params: { threadId: String(threadId) } }).pipe(
              Command.asNoop,
            ),
          )
    },
    LinkedToMessage: ($, { id }) => $.run(FetchFound.make({ id })),
    LoadedFound: ($, { part }) =>
      $.evolve({ found: part, loadingOlder: false, loadingLater: false, scrolledUp: true }),
    LoadFoundFailed: ($, { error }) => $.evolve({ loadingLater: false, sendError: error }),
    ClickedLater: $ => {
      const last = $.model.found?.messages.at(-1)
      if ($.model.loadingLater || last === undefined) return $.model
      return $.evolve({ loadingLater: true }).run(FetchLaterWebChat.make({ after: last.id }))
    },
    LoadedLater: ($, { page }) => {
      const { found } = $.model
      const first = page.messages[0]
      if (found === null || (first && first.id <= (found.messages.at(-1)?.id ?? 0))) {
        return $.evolve({ loadingLater: false })
      }
      return $.evolve({
        loadingLater: false,
        found: {
          ...found,
          messages: [...found.messages, ...page.messages],
          hasLater: page.hasMore,
        },
      })
    },
    ClosedTasks: $ => {
      const next = $.evolve({ tasksOpen: false })
      return $.props.panel === undefined
        ? next
        : next.run(AppNavigation.Chat.push().pipe(Command.asNoop))
    },
    ClosedThread: $ => $.run(AppNavigation.Chat.push().pipe(Command.asNoop)),
    ChangedChatRatio: ($, { ratio }) => $.evolve({ chatRatio: ratio }),
    ChangedResizing: ($, { resizing }) => $.evolve({ resizing }),
  },
  view: (h, model) => {
    const chatResult = h.queries.chat
    const page = queryValue(chatResult)
    if (page === undefined) return renderUnloaded(h, chatResult)
    const lastReadId = page.lastReadId ?? 0
    const threadId = h.props.threadId
    const hasThread = threadId !== undefined

    const { tasksOpen, searchOpen } = openPanels(model, h.props)
    return h.div
      .class(
        cn(
          'relative flex min-h-0 min-w-0 flex-1 flex-col md:mr-2 md:mb-2',
          model.resizing && 'select-none',
        ),
      )
      .children(
        renderHeader(h, taskCount(page), page.runningJobs ?? 0, { tasksOpen, searchOpen }),
        hasThread ? null : renderPhoneHeader(h, page, model.typingNow),
        h.div
          .class(cn('relative flex min-h-0 min-w-0 flex-1', (tasksOpen || searchOpen) && 'gap-2'))
          .children(
            renderChatPane(
              h,
              {
                ...shownPart(model, page),
                hasPills:
                  hasSecretCards(queryValue(h.queries.cards)) ||
                  hasBrowserCards(queryValue(h.queries.browser)) ||
                  hasMachineCards(queryValue(h.queries.machines)),
                lastReadId,
                initialBoundary: model.initialBoundary ?? lastReadId,
                scrollToEndSeq: model.scrollToEndSeq,
                loadingLater: model.loadingLater,
                typingNow: model.typingNow,
                workingTasks: taskCount(page),
                dragging: model.dragging,
                text: model.text,
                files: model.files,
                mention: model.mention,
                sending: model.sending,
                sendError: model.sendError,
                replyTo: model.replyTo,
                focusSeq: model.focusSeq,
                chatRatio: model.chatRatio,
              },
              threadId,
            ),
            ...renderSidePane(h, model, threadId, { tasksOpen, searchOpen }),
          ),
      )
  },
})

function openPanels(
  model: { readonly tasksOpen: boolean; readonly searchOpen: boolean },
  props: {
    readonly threadId?: number | undefined
    readonly panel?: 'tasks' | 'search' | undefined
  },
) {
  const hasThread = props.threadId !== undefined
  return {
    tasksOpen: !hasThread && (props.panel === 'tasks' || (model.tasksOpen && !props.panel)),
    searchOpen: !hasThread && (props.panel === 'search' || (model.searchOpen && !props.panel)),
  }
}

/** The menu, Blob-1's face over the model that answers, and search. */
function renderPhoneHeader(h: Html.H<typeof WebChatMessage.Type>, page: ChatPage, now: number) {
  const typing = (page.typingThreadId ?? null) === null && (page.typingUntil ?? 0) > now
  const mood = typing || taskCount(page) > 0 ? 'awake' : 'asleep'
  return PhoneHeader(h, {
    floating: true,
    middle: h.div
      .class('flex min-w-0 flex-col items-center')
      .children(
        BlobFace(h, { mood, lively: true, className: 'size-[46px] text-primary' }),
        ModelPicker(h, { key: 'phone-model-picker', props: { phone: true } }),
      ),
    right: h.a
      .attrs({ href: AppRoute.Search.href(), 'aria-label': 'Search messages' })
      .class(phoneButtonClass)
      .children(LineIcon(h, 'search', 'size-[25px]')),
  })
}

/** What sits beside the chat: a thread behind its resize handle, search, the task list, or nothing. */
function renderSidePane(
  h: Html.H<typeof WebChatMessage.Type>,
  model: { readonly chatRatio: number; readonly resizing: boolean },
  threadId: number | undefined,
  { tasksOpen, searchOpen }: { readonly tasksOpen: boolean; readonly searchOpen: boolean },
) {
  if (threadId === undefined) {
    if (searchOpen) {
      return [
        SearchPanel(h, {
          key: 'search',
          onEmit: {
            Closed: () => WebChatMessage.ClosedSearch(),
            Opened: ({ message }) => WebChatMessage.OpenedFound({ message }),
          },
        }),
      ]
    }
    if (!tasksOpen) return []
    return [TasksPanel(h, { key: 'tasks', onEmit: { Closed: () => WebChatMessage.ClosedTasks() } })]
  }
  return [
    renderSplitResizeHandle(h, model.chatRatio, model.resizing),
    ThreadPane(h, {
      key: `thread-${threadId}`,
      props: { threadId, variant: 'split' },
      onEmit: {
        Closed: () => WebChatMessage.ClosedThread(),
        OpenedInChat: () => undefined,
        MarkedDone: () => undefined,
        Reopened: () => undefined,
      },
    }),
  ]
}

/** The pane before there is anything to show: blank while loading, or why it could not load. */
function renderUnloaded(
  h: Html.H<typeof WebChatMessage.Type>,
  result: Parameters<typeof queryErrorMessage>[0],
) {
  const pane = 'linear-canvas flex min-h-0 min-w-0 flex-1 md:my-2 md:mr-2'
  if (!AsyncResult.isFailure(result)) return h.div.class(pane).children(ChatSkeleton(h))
  return h.div
    .class(cn(pane, 'items-center justify-center p-6'))
    .children(
      PageError(
        h,
        queryErrorMessage(result, 'Failed to load chat'),
        WebChatMessage.RefreshRequested(),
      ),
    )
}

/** How many tasks and background commands run. */
function runningLabel(tasks: number, jobs: number): string {
  if (jobs > 0) return `${tasks + jobs} running`
  if (tasks === 0) return 'Tasks'
  return tasks === 1 ? '1 task running' : `${tasks} tasks running`
}

/** The title strip: the name, then how many tasks are running and the model picker. */
function renderHeader(
  h: Html.H<typeof WebChatMessage.Type>,
  workingTasks: number,
  jobs: number,
  { tasksOpen, searchOpen }: { readonly tasksOpen: boolean; readonly searchOpen: boolean },
) {
  return TitleStrip(
    h,
    'Blob-1',
    [
      h.button
        .attrs({
          type: 'button',
          'aria-label': 'Search messages',
          'aria-expanded': searchOpen ? 'true' : 'false',
        })
        .class(
          cn(
            'grid size-7 place-items-center rounded-lg text-muted-foreground hover:bg-accent',
            searchOpen && 'bg-accent',
            focusRingClassName,
          ),
        )
        .on('click', WebChatMessage.ToggledSearch())
        .children(SearchIcon(h, { className: 'size-3.5' })),
      h.button
        .attrs({ type: 'button', 'aria-expanded': tasksOpen ? 'true' : 'false' })
        .class(
          cn(
            'flex h-7 items-center gap-1.5 rounded-lg px-2 text-xs text-muted-foreground hover:bg-accent',
            tasksOpen && 'bg-accent',
            focusRingClassName,
          ),
        )
        .on('click', WebChatMessage.ToggledTasks())
        .children(
          workingTasks + jobs > 0
            ? h.span.attrs({ 'aria-hidden': 'true' }).class('size-[7px] rounded-full bg-amber-600')
            : null,
          runningLabel(workingTasks, jobs),
        ),
      ModelPicker(h, { key: 'model-picker', props: {} }),
    ],
    // A phone has a header of its own.
    { mobile: false },
  )
}

function renderSplitResizeHandle(
  h: Html.H<typeof WebChatMessage.Type>,
  chatRatio: number,
  resizing: boolean,
) {
  return h.button
    .key('split-resize')
    .attrs({
      type: 'button',
      'aria-label': 'Resize chat and thread panels',
    })
    .class(
      cn(
        'group/resize relative hidden w-2 shrink-0 cursor-col-resize items-center justify-center rounded-full border-0 bg-transparent p-0 outline-none before:absolute before:-inset-x-1 before:inset-y-0 md:flex',
        focusRingClassName,
      ),
    )
    .onMount(AttachSplitResize({ ratio: chatRatio }).pipe(Mount.map(mapResizeEvent)))
    .children(
      h.span
        .attrs({ 'aria-hidden': 'true' })
        .class(
          cn(
            'h-10 w-[3px] rounded-full transition-colors',
            resizing
              ? 'bg-foreground/35'
              : 'bg-transparent group-hover/resize:bg-border group-focus-visible/resize:bg-border',
          ),
        ),
    )
}

const hasSecretCards = (cards: typeof SecretCards.Type | undefined): boolean =>
  cards !== undefined && cards.asks.length + cards.shares.length > 0

function renderChatPane(
  h: Html.H<typeof WebChatMessage.Type>,
  model: {
    readonly messages: ReadonlyArray<ChatMessage>
    readonly hasMore: boolean
    readonly lastReadId: number
    readonly initialBoundary: number | null
    readonly scrollToEndSeq: number
    readonly scrolledUp: boolean
    readonly foundId: number | null
    readonly hasLater: boolean
    readonly loadingLater: boolean
    readonly typingUntil: number | null
    readonly typingNow: number
    readonly workingTasks: number
    readonly dragging: boolean
    readonly text: string
    readonly files: ReadonlyArray<Attached>
    readonly mention: Mention | null
    readonly sending: boolean
    readonly sendError: string | null
    readonly replyTo: ChatMessage | null
    readonly focusSeq: number
    readonly chatRatio: number
    readonly hasPills: boolean
  },
  threadId: number | undefined,
) {
  const hasThread = threadId !== undefined
  const typing = model.typingUntil !== null && model.typingUntil > model.typingNow
  const boundary = Math.min(model.initialBoundary ?? model.lastReadId, model.lastReadId)
  const firstUnreadId =
    model.foundId !== null
      ? null
      : (model.messages.find(m => m.bot && m.id > 0 && m.id > boundary)?.id ?? null)

  return h.div
    .class(
      cn(
        'linear-canvas relative flex min-h-0 min-w-0 flex-col overflow-hidden',
        hasThread ? 'hidden md:flex md:flex-none' : 'flex-1',
      ),
    )
    .attrs(hasThread ? { style: `width: calc((100% - 8px) * ${model.chatRatio})` } : {})
    .children(
      h.div
        .class('relative flex min-h-0 flex-1 flex-col')
        .onMount(AttachDropZone().pipe(Mount.map(mapDropEvent)))
        .children(
          model.dragging
            ? h.div
                .class(
                  'pointer-events-none absolute inset-2 z-20 grid place-items-center rounded-2xl border-2 border-dashed border-primary bg-background/90 text-sm font-medium',
                )
                .children('Drop files to attach')
            : null,
          renderChatTimeline(h, {
            messages: model.messages,
            hasMore: model.hasMore,
            lastReadId: model.lastReadId,
            scrollToEndSeq: model.scrollToEndSeq,
            typing,
            foundId: model.foundId,
            hasLater: model.hasLater,
            loadingLater: model.loadingLater,
            firstUnreadId,
            threadId,
            hasReply: model.replyTo !== null,
            hasFiles: model.files.length > 0,
            hasPills: model.hasPills,
          }),
          ChatComposerView(h, {
            composerName: 'chat',
            placeholder: 'Message Blob-1…',
            text: model.text,
            files: model.files,
            mention: model.mention,
            sending: model.sending,
            typing,
            workingTasks: model.workingTasks,
            error: model.sendError,
            pills: 'always',
            waiting: true,
            replyTo: model.replyTo,
            focusSeq: model.focusSeq,
            scrolledUp: model.scrolledUp,
            scrollToEndLabel: 'Scroll to the newest message',
            onScrollToEnd: WebChatMessage.ClickedScrollToEnd(),
            onInput: value => WebChatMessage.UpdatedText({ value }),
            onFilesChosen: files => WebChatMessage.AddedFiles({ files }),
            onRemoveFile: index => WebChatMessage.RemovedFile({ index }),
            onMention: mention => WebChatMessage.Mentioning({ mention }),
            onMentioned: file => WebChatMessage.Mentioned({ file }),
            onCancelReply: WebChatMessage.CancelledReply(),
            onSubmit: WebChatMessage.Submitted(),
            onComposerEvent: mapComposerEvent,
          }),
        ),
    )
}

function mapScrollEvent(event: ChatScrollEvent) {
  switch (event._tag) {
    case 'Scrolled':
      return WebChatMessage.Scrolled({ scrolledUp: event.scrolledUp })
    case 'ReachedTop':
      return WebChatMessage.ReachedTop()
    case 'ViewedLatest':
      return WebChatMessage.ViewedLatest({ upToId: event.upToId })
  }
}

function mapDropEvent(event: DropZoneEvent) {
  return event._tag === 'Dragging'
    ? WebChatMessage.SetDragging({ active: event.active })
    : WebChatMessage.AddedFiles({ files: event.files })
}

function mapComposerEvent(event: ComposerInputEvent) {
  switch (event._tag) {
    case 'Submitted':
      return WebChatMessage.Submitted()
    case 'CancelledReply':
      return WebChatMessage.CancelledReply()
    case 'Mentioning':
      return WebChatMessage.Mentioning({ mention: event.mention })
    case 'PastedFiles':
      return WebChatMessage.AddedFiles({ files: event.files })
  }
}

function mapResizeEvent(event: SplitResizeEvent) {
  return event._tag === 'ChangedRatio'
    ? WebChatMessage.ChangedChatRatio({ ratio: event.ratio })
    : WebChatMessage.ChangedResizing({ resizing: event.resizing })
}

function renderChatTimeline(
  h: Html.H<typeof WebChatMessage.Type>,
  opts: {
    readonly messages: ReadonlyArray<ChatMessage>
    readonly hasMore: boolean
    readonly lastReadId: number
    readonly scrollToEndSeq: number
    readonly typing: boolean
    readonly foundId: number | null
    readonly hasLater: boolean
    readonly loadingLater: boolean
    readonly firstUnreadId: number | null
    readonly threadId: number | undefined
    readonly hasReply: boolean
    readonly hasFiles: boolean
    readonly hasPills: boolean
  },
) {
  return h.div
    .key(opts.foundId === null ? 'newest' : `found-${opts.foundId}`)
    .class(
      'scrollbar-gutter-both scrollbar-hide flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain',
    )
    .onMount(
      AttachChatScroller({
        firstId: opts.messages[0]?.id ?? null,
        messageCount: opts.messages.length,
        // Looking at an old part of the chat reads nothing.
        latestBotId: opts.foundId === null ? latestBotId(opts.messages) : 0,
        lastReadId: opts.lastReadId,
        hasMore: opts.hasMore,
        dismiss: false,
        scrollToEndSeq: opts.scrollToEndSeq,
        targetId: opts.foundId,
      }).pipe(Mount.map(mapScrollEvent)),
    )
    .children(
      h.ol
        .attrs({ 'aria-label': 'Messages', 'aria-live': 'polite' })
        .class(
          cn(
            'mx-auto mt-auto flex w-full max-w-2xl shrink-0 flex-col px-4 pt-32 md:pt-6',
            floatingComposerPaddingClass(opts.hasReply, opts.hasFiles),
            opts.hasPills && '[--composer-extra:38px] md:[--composer-extra:30px]',
          ),
        )
        .children(
          opts.messages.length === 0 && !opts.typing
            ? h.li
                .class('flex flex-col items-center gap-3 pb-4')
                .children(
                  BlobTile(h, 'size-9 rounded-[10px] shadow-[var(--shadow-card)]'),
                  h.h1
                    .class('text-[20px] font-medium tracking-[-0.015em] text-foreground')
                    .children('What’s on your mind?'),
                )
            : null,
          ...opts.messages.flatMap((message, index, items) => {
            const showNew = opts.firstUnreadId === message.id
            const grouped = items[index - 1]?.bot === message.bot && !showNew
            const hasReplies = message.id > 0 && (message.replyCount ?? 0) > 0
            const row = h.li
              .key(String(message.id))
              .attrs({ 'data-message-id': String(message.id) })
              .class(
                cn(
                  'group/msg flex max-w-[92%] flex-col gap-1 first:mt-0 md:max-w-[85%]',
                  grouped ? 'mt-1.5' : 'mt-5',
                  message.bot ? 'self-start items-start' : 'self-end items-end',
                  opts.foundId === message.id && 'rounded-2xl ring-2 ring-primary/40 ring-offset-4',
                ),
              )
              .children(
                MessageBubble(h, {
                  message,
                  retry: retryFor(items, message, null),
                  onReply: m => WebChatMessage.StartedReply({ message: m }),
                  onOpenThread: id => WebChatMessage.OpenedThread({ id }),
                }),
                hasReplies ? renderThreadPill(h, message, opts.threadId === message.id) : null,
              )
            return showNew ? [NewDivider(h), row] : [row]
          }),
          opts.hasLater
            ? h.li
                .key('later')
                .class('mt-4 flex justify-center')
                .children(
                  h.button
                    .attrs({ type: 'button' })
                    .disabled(opts.loadingLater)
                    .class(buttonClass({ variant: 'ghost', size: 'xs' }))
                    .on('click', WebChatMessage.ClickedLater())
                    .children(opts.loadingLater ? 'Loading…' : 'Load later messages'),
                )
            : null,
        ),
    )
}

function renderThreadPill(
  h: Html.H<typeof WebChatMessage.Type>,
  message: ChatMessage,
  active: boolean,
) {
  const replyCount = message.replyCount ?? 0
  const unreadCount = message.unreadCount ?? 0
  const lastReplyAt = message.lastReplyAt ?? null
  const hasUnread = unreadCount > 0
  return h.button
    .attrs({ type: 'button' })
    .class(
      cn(
        'inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-full border px-3 py-1 text-[13px] transition-colors md:min-h-0 md:rounded-[8px] md:px-2.5 md:py-1 md:text-xs',
        focusRingClassName,
        active
          ? 'border-primary/40 bg-accent text-foreground'
          : hasUnread
            ? 'border-destructive/35 bg-destructive/5 text-foreground hover:border-destructive/50 hover:bg-destructive/10'
            : 'border-border/70 bg-card/80 text-muted-foreground hover:border-border hover:bg-accent/70 hover:text-foreground',
      ),
    )
    .on('click', WebChatMessage.OpenedThread({ id: message.id }))
    .children(
      hasUnread
        ? h.span
            .attrs({ 'aria-hidden': 'true' })
            .class('size-1.5 shrink-0 rounded-full bg-destructive')
        : MessageSquareIcon(h, { className: 'size-3.5 shrink-0 text-primary' }),
      hasUnread
        ? h.span.class('font-semibold text-destructive tabular-nums').children(`${unreadCount} new`)
        : null,
      h.span
        .class('font-medium text-foreground tabular-nums')
        .children(
          `${hasUnread ? '· ' : ''}${replyCount === 1 ? '1 reply' : `${replyCount} replies`}`,
        ),
      lastReplyAt !== null
        ? h.span
            .class('truncate text-muted-foreground')
            .children(`· ${formatShortTime(lastReplyAt)}`)
        : null,
      ChevronRightIcon(h, { className: 'size-3.5 shrink-0 text-muted-foreground' }),
    )
}
