import { Api } from '@blob-1/client/api'
import { ChatMessage, ChatPage } from '@blob-1/contracts'
import { Duration, Effect, Schema } from 'effect'
import { HttpClient } from 'effect/http'
import { AsyncResult } from 'effect/reactivity'
import { Command, Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { BlobTile } from '~/components/BlobMark'
import { ChevronRightIcon, MessageSquareIcon } from '~/components/icons'
import { PageError, TitleStrip, focusRingClassName } from '~/components/layout/Page'
import {
  ChatHistoryQuery,
  ChatUnreadQuery,
  InvalidateQueries,
  queryErrorMessage,
  queryValue,
} from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'
import { AppNavigation } from '~/routes'

import { mergeFiles } from './ChatImages'
import {
  AttachChatScroller,
  AttachImageDropZone,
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
import { TasksPanel } from './TasksPanel'
import { MarkChatRead, ThreadPane, uploadChatImage } from './ThreadPane'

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
  SentChat: {},
  SendFailed: { error: Schema.String },
  TypingExpired: {},
  OpenedThread: { id: Schema.Int },
  ClosedThread: {},
  ToggledTasks: {},
  ClosedTasks: {},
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

export class SendWebChat extends Command.Service<SendWebChat>()('webchat/SendWebChat', {
  args: {
    text: Schema.String,
    files: Schema.Array(Schema.instanceOf(File)),
    quoteId: Schema.optional(Schema.Int),
  },
  success: WebChatMessage,
  invalidates: () => [ChatHistoryQuery, ChatUnreadQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const http = yield* HttpClient.HttpClient
      return ({ text, files, quoteId }) =>
        Effect.gen(function* () {
          const images = [
            ...new Set(
              yield* Effect.forEach(files, uploadChatImage, { concurrency: 2 }).pipe(
                Effect.provideService(HttpClient.HttpClient, http),
              ),
            ),
          ]
          const request = quoteId === undefined ? { text, images } : { text, images, quoteId }
          yield* api.request('chat.send', request)
          return WebChatMessage.SentChat()
        }).pipe(
          Effect.catch(err =>
            Effect.succeed(WebChatMessage.SendFailed({ error: formatApiError(err) })),
          ),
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
    files: Schema.Array(Schema.instanceOf(File)),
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
  },
}).make({
  init: () => ({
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
  }),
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
      const hasMore = $.model.olderHasMore !== null ? $.model.olderHasMore : page.hasMore
      const all = mergeChatMessages($.model.olderMessages, page.messages, [])
      if (!hasMore || all.length === 0) return $.model
      const before = all[0]?.id ?? 0
      return $.evolve({ loadingOlder: true }).run(FetchOlderWebChat.make({ before }))
    },
    LoadedOlder: ($, { page }) =>
      $.evolve({
        loadingOlder: false,
        olderMessages: prev => [...page.messages, ...prev],
        olderHasMore: page.hasMore,
      }),
    LoadOlderFailed: $ => $.evolve({ loadingOlder: false }),
    Scrolled: ($, { scrolledUp }) => $.evolve({ scrolledUp }),
    ClickedScrollToEnd: $ => $.evolve({ scrollToEndSeq: s => s + 1 }),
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
        text: '',
        files: [],
        replyTo: null,
        sending: true,
        sentSeq: s => s + 1,
        lastSubmittedText: text,
        sendError: null,
      }).run(SendWebChat.make(quoteId !== undefined ? { text, files, quoteId } : { text, files }))
    },
    SentChat: $ =>
      $.evolve({
        sending: false,
        lastSubmittedText: '',
        sendError: null,
      }),
    SendFailed: ($, { error }) =>
      $.evolve({
        sending: false,
        pendingMessages: [],
        text: $.model.text === '' ? $.model.lastSubmittedText : $.model.text,
        lastSubmittedText: '',
        sendError: error,
      }),
    TypingExpired: $ => $.evolve({ typingNow: Date.now() / 1000 }),
    OpenedThread: ($, { id }) =>
      $.evolve({ tasksOpen: false }).run(
        AppNavigation.Thread.push({ params: { threadId: String(id) } }).pipe(Command.asNoop),
      ),
    // The panel takes the thread's place, so opening it closes the thread.
    ToggledTasks: $ => {
      if ($.model.tasksOpen) return $.evolve({ tasksOpen: false })
      const next = $.evolve({ tasksOpen: true })
      return $.props.threadId === undefined
        ? next
        : next.run(AppNavigation.Chat.push().pipe(Command.asNoop))
    },
    ClosedTasks: $ => $.evolve({ tasksOpen: false }),
    ClosedThread: $ => $.run(AppNavigation.Chat.push().pipe(Command.asNoop)),
    ChangedChatRatio: ($, { ratio }) => $.evolve({ chatRatio: ratio }),
    ChangedResizing: ($, { resizing }) => $.evolve({ resizing }),
  },
  view: (h, model) => {
    const chatResult = h.queries.chat
    const page = queryValue(chatResult)
    if (page === undefined) return renderUnloaded(h, chatResult)
    const lastReadId = page.lastReadId ?? 0
    const messages = mergeChatMessages(model.olderMessages, page.messages, model.pendingMessages)
    const hasMore = model.olderHasMore !== null ? model.olderHasMore : page.hasMore
    const typingUntil = (page.typingThreadId ?? null) === null ? page.typingUntil : null

    const threadId = h.props.threadId
    const hasThread = threadId !== undefined

    const tasksOpen = model.tasksOpen && !hasThread
    return h.div
      .class(
        cn('flex min-h-0 min-w-0 flex-1 flex-col md:mr-2 md:mb-2', model.resizing && 'select-none'),
      )
      .children(
        renderHeader(h, taskCount(page), tasksOpen, hasThread),
        h.div.class(cn('relative flex min-h-0 min-w-0 flex-1', tasksOpen && 'gap-2')).children(
          renderChatPane(
            h,
            {
              messages,
              hasMore,
              lastReadId,
              initialBoundary: model.initialBoundary ?? lastReadId,
              scrollToEndSeq: model.scrollToEndSeq,
              scrolledUp: model.scrolledUp,
              typingUntil,
              typingNow: model.typingNow,
              workingTasks: taskCount(page),
              dragging: model.dragging,
              text: model.text,
              files: model.files,
              sending: model.sending,
              sendError: model.sendError,
              replyTo: model.replyTo,
              focusSeq: model.focusSeq,
              chatRatio: model.chatRatio,
            },
            threadId,
          ),
          ...renderSidePane(h, model, threadId, tasksOpen),
        ),
      )
  },
})

/** What sits beside the chat: a thread behind its resize handle, the task list, or nothing. */
function renderSidePane(
  h: Html.H<typeof WebChatMessage.Type>,
  model: { readonly chatRatio: number; readonly resizing: boolean },
  threadId: number | undefined,
  tasksOpen: boolean,
) {
  if (threadId === undefined) {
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
  if (!AsyncResult.isFailure(result)) return h.div.class(pane)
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

/** The title strip: the name, then how many tasks are running and the model picker. */
function renderHeader(
  h: Html.H<typeof WebChatMessage.Type>,
  workingTasks: number,
  tasksOpen: boolean,
  hasThread: boolean,
) {
  return TitleStrip(
    h,
    'Blob-1',
    [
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
          workingTasks > 0
            ? h.span.attrs({ 'aria-hidden': 'true' }).class('size-[7px] rounded-full bg-amber-600')
            : null,
          workingTasks === 0
            ? 'Tasks'
            : workingTasks === 1
              ? '1 task running'
              : `${workingTasks} tasks running`,
        ),
      ModelPicker(h, { key: 'model-picker', props: {} }),
    ],
    // A thread on a phone fills the screen with a header of its own.
    { mobile: !hasThread },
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

function renderChatPane(
  h: Html.H<typeof WebChatMessage.Type>,
  model: {
    readonly messages: ReadonlyArray<ChatMessage>
    readonly hasMore: boolean
    readonly lastReadId: number
    readonly initialBoundary: number | null
    readonly scrollToEndSeq: number
    readonly scrolledUp: boolean
    readonly typingUntil: number | null
    readonly typingNow: number
    readonly workingTasks: number
    readonly dragging: boolean
    readonly text: string
    readonly files: ReadonlyArray<File>
    readonly sending: boolean
    readonly sendError: string | null
    readonly replyTo: ChatMessage | null
    readonly focusSeq: number
    readonly chatRatio: number
  },
  threadId: number | undefined,
) {
  const hasThread = threadId !== undefined
  const typing = model.typingUntil !== null && model.typingUntil > model.typingNow
  const boundary = Math.min(model.initialBoundary ?? model.lastReadId, model.lastReadId)
  const firstUnreadId = model.messages.find(m => m.bot && m.id > 0 && m.id > boundary)?.id ?? null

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
        .onMount(AttachImageDropZone().pipe(Mount.map(mapDropEvent)))
        .children(
          model.dragging
            ? h.div
                .class(
                  'pointer-events-none absolute inset-2 z-20 grid place-items-center rounded-2xl border-2 border-dashed border-primary bg-background/90 text-sm font-medium',
                )
                .children('Drop images to attach')
            : null,
          renderChatTimeline(h, {
            messages: model.messages,
            hasMore: model.hasMore,
            lastReadId: model.lastReadId,
            scrollToEndSeq: model.scrollToEndSeq,
            typing,
            firstUnreadId,
            threadId,
            hasReply: model.replyTo !== null,
            hasFiles: model.files.length > 0,
          }),
          ChatComposerView(h, {
            composerName: 'chat',
            placeholder: 'Message Blob-1…',
            text: model.text,
            files: model.files,
            sending: model.sending,
            typing,
            workingTasks: model.workingTasks,
            error: model.sendError,
            replyTo: model.replyTo,
            focusSeq: model.focusSeq,
            scrolledUp: model.scrolledUp,
            scrollToEndLabel: 'Scroll to the newest message',
            onScrollToEnd: WebChatMessage.ClickedScrollToEnd(),
            onInput: value => WebChatMessage.UpdatedText({ value }),
            onFilesChosen: files => WebChatMessage.AddedFiles({ files }),
            onRemoveFile: index => WebChatMessage.RemovedFile({ index }),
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
    readonly firstUnreadId: number | null
    readonly threadId: number | undefined
    readonly hasReply: boolean
    readonly hasFiles: boolean
  },
) {
  return h.div
    .class(
      'scrollbar-gutter-both scrollbar-hide flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain',
    )
    .onMount(
      AttachChatScroller({
        firstId: opts.messages[0]?.id ?? null,
        messageCount: opts.messages.length,
        latestBotId: latestBotId(opts.messages),
        lastReadId: opts.lastReadId,
        hasMore: opts.hasMore,
        dismiss: false,
        scrollToEndSeq: opts.scrollToEndSeq,
      }).pipe(Mount.map(mapScrollEvent)),
    )
    .children(
      h.ol
        .attrs({ 'aria-label': 'Messages', 'aria-live': 'polite' })
        .class(
          cn(
            'mx-auto mt-auto flex w-full max-w-2xl shrink-0 flex-col px-4 pt-6',
            floatingComposerPaddingClass(opts.hasReply, opts.hasFiles),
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
              .class(
                cn(
                  'group/msg flex max-w-[92%] flex-col gap-1 first:mt-0 md:max-w-[85%]',
                  grouped ? 'mt-1.5' : 'mt-5',
                  message.bot ? 'self-start items-start' : 'self-end items-end',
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
