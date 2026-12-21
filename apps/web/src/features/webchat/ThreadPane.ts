import { Api, ApiError } from '@blob-1/client/api'
import { serverUrl } from '@blob-1/client/serverUrl'
import { ChatImage, ChatMessage, ThreadPage } from '@blob-1/contracts'
import { Duration, Effect, Schema } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { AsyncResult } from 'effect/reactivity'
import { Command, Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import {
  ArrowUpRightIcon,
  ChevronLeftIcon,
  MessageSquareIcon,
  RotateCcwIcon,
} from '~/components/icons'
import { PageError, focusRingClassName } from '~/components/layout/Page'
import { TipButton } from '~/components/ui/TipButton'
import { buttonClass } from '~/components/ui/styles'
import {
  ChatHistoryQuery,
  ChatThreadQuery,
  ChatUnreadQuery,
  InvalidateQueries,
  queryErrorMessage,
} from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'

import { chatImageFileKey, isAcceptedChatImage } from './ChatImages'
import {
  AttachChatScroller,
  AttachImageDropZone,
  type ChatScrollEvent,
  type ComposerInputEvent,
  type DropZoneEvent,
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

const decodeImage = Schema.decodeUnknownEffect(ChatImage)

export const uploadChatImage = Effect.fn('Chat.uploadImage')(function* (file: File) {
  const http = yield* HttpClient.HttpClient
  const bytes = yield* Effect.tryPromise({
    try: () => file.arrayBuffer().then(buf => new Uint8Array(buf)),
    catch: () => new ApiError({ message: 'Could not upload ' + file.name }),
  })
  const request = HttpClientRequest.post(serverUrl('/api/images')).pipe(
    HttpClientRequest.bodyUint8Array(bytes, file.type || 'application/octet-stream'),
  )
  const response = yield* http
    .execute(request)
    .pipe(Effect.mapError(() => new ApiError({ message: 'Could not upload ' + file.name })))
  if (response.status < 200 || response.status >= 300) {
    return yield* new ApiError({ message: 'Image upload failed' })
  }
  const name = yield* response.text.pipe(
    Effect.mapError(() => new ApiError({ message: 'Could not upload ' + file.name })),
  )
  return yield* decodeImage(name)
})

const pendingReply = (
  seq: number,
  text: string,
  threadId: number,
  afterId: number,
): PendingChatMessage => ({
  afterId,
  id: -(seq + 1),
  bot: false,
  text,
  threadId,
  createdAt: Math.floor(Date.now() / 1000),
})

function mergeThreadMessages(
  older: ReadonlyArray<ChatMessage>,
  latest: ReadonlyArray<ChatMessage>,
  pending: ReadonlyArray<PendingChatMessage>,
): ReadonlyArray<ChatMessage> {
  if (older.length === 0 && pending.length === 0) return latest
  const latestIds = new Set(latest.map(m => m.id))
  const uniqueOlder = older.filter(m => !latestIds.has(m.id))
  return [...uniqueOlder, ...latest, ...reconcilePendingMessages(pending, latest)]
}

const ThreadMessage = UiSchema.TaggedEnum({
  ThreadSynced: { page: ThreadPage, settled: Schema.Boolean },
  RefreshRequested: {},
  LoadedOlder: { page: ThreadPage },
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
  SentReply: {},
  SendFailed: { error: Schema.String },
  TypingExpired: {},
  ClickedClose: {},
  ClickedOpenInChat: {},
  ClickedMarkDone: {},
  ClickedReopen: {},
})

export const ThreadPaneEvents = UiSchema.TaggedEnum({
  Closed: {},
  OpenedInChat: {},
  MarkedDone: {},
  Reopened: {},
})

export class FetchOlderThread extends Command.Service<FetchOlderThread>()(
  'webchat/FetchOlderThread',
  {
    args: { threadId: Schema.Int, before: Schema.Int },
    success: ThreadMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ threadId, before }) =>
        api.request('chat.thread', { threadId, before, limit: 60 }).pipe(
          Effect.match({
            onSuccess: page => ThreadMessage.LoadedOlder({ page }),
            onFailure: () => ThreadMessage.LoadOlderFailed(),
          }),
        )
    }),
  )
}

export class SendThreadReply extends Command.Service<SendThreadReply>()('webchat/SendThreadReply', {
  args: {
    threadId: Schema.Int,
    text: Schema.String,
    files: Schema.Array(Schema.instanceOf(File)),
    quoteId: Schema.optional(Schema.Int),
  },
  success: ThreadMessage,
  invalidates: ({ threadId }) => [
    ChatThreadQuery.entry({ threadId, limit: 60 }),
    ChatHistoryQuery,
    ChatUnreadQuery,
  ],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const http = yield* HttpClient.HttpClient
      return ({ threadId, text, files, quoteId }) =>
        Effect.gen(function* () {
          const images = [
            ...new Set(
              yield* Effect.forEach(files, uploadChatImage, { concurrency: 2 }).pipe(
                Effect.provideService(HttpClient.HttpClient, http),
              ),
            ),
          ]
          const request =
            quoteId === undefined ? { text, images, threadId } : { text, images, threadId, quoteId }
          yield* api.request('chat.send', request)
          return ThreadMessage.SentReply()
        }).pipe(
          Effect.catch(err =>
            Effect.succeed(ThreadMessage.SendFailed({ error: formatApiError(err) })),
          ),
        )
    }),
  )
}

export class MarkChatRead extends Command.Service<MarkChatRead>()('webchat/MarkChatRead', {
  args: {
    threadId: Schema.NullOr(Schema.Int),
    upToId: Schema.Int,
    dismiss: Schema.optional(Schema.Boolean),
  },
  invalidates: () => [ChatUnreadQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ threadId, upToId, dismiss }) =>
        api
          .request(
            'chat.markRead',
            dismiss === true ? { threadId, upToId, dismiss: true } : { threadId, upToId },
          )
          .pipe(Effect.ignore)
    }),
  )
}

const TypingTimeout = Command.make(
  'webchat/ThreadTypingTimeout',
  { args: { waitMs: Schema.Finite }, mode: 'switch' },
  ({ waitMs }) =>
    Effect.sleep(Duration.millis(Math.max(50, waitMs + 50))).pipe(
      Effect.as(ThreadMessage.TypingExpired()),
    ),
)

function mergeFiles(existing: ReadonlyArray<File>, incoming: ReadonlyArray<File>) {
  const seen = new Set(existing.map(chatImageFileKey))
  const next = [...existing]
  for (const file of incoming) {
    if (!isAcceptedChatImage(file)) continue
    const key = chatImageFileKey(file)
    if (!seen.has(key)) {
      seen.add(key)
      next.push(file)
    }
  }
  return next
}

const splitPaneClassName = 'linear-canvas flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden'
const inboxPaneClassName = 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background'

export const ThreadPane = Html.component({
  name: 'ThreadPane',
  props: Schema.Struct({
    threadId: Schema.Int,
    variant: Schema.optional(Schema.Literals(['split', 'inbox'])),
    archived: Schema.optional(Schema.Boolean),
    showOpenInChat: Schema.optional(Schema.Boolean),
    showMarkDone: Schema.optional(Schema.Boolean),
    showReopen: Schema.optional(Schema.Boolean),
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
  }),
  message: ThreadMessage,
  events: ThreadPaneEvents,
  queries: {
    thread: {
      query: ChatThreadQuery,
      args: ({ props }) => ({ threadId: props.threadId, limit: 60 }),
      onChange: result =>
        AsyncResult.isSuccess(result)
          ? ThreadMessage.ThreadSynced({ page: result.value, settled: !result.waiting })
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
  }),
  update: {
    ThreadSynced: ($, { page }) => {
      const typingUntil = page.typingThreadId === page.starter.id ? page.typingUntil : null
      const now = Date.now() / 1000
      const lastRead = page.lastReadId ?? 0
      const next = $.evolve({
        initialBoundary: b => (b === null ? lastRead : b),
        typingNow: now,
        pendingMessages: prev => reconcilePendingMessages(prev, page.messages),
      })
      if (typingUntil !== null && typingUntil > now) {
        return next.run(TypingTimeout.make({ waitMs: (typingUntil - now) * 1000 }))
      }
      return next
    },
    RefreshRequested: $ => $.run(InvalidateQueries.make({ keys: ['chat'] }).pipe(Command.asNoop)),
    ReachedTop: $ => {
      if ($.model.loadingOlder || !AsyncResult.isSuccess($.queries.thread)) return $.model
      const page = $.queries.thread.value
      const hasMore = $.model.olderHasMore !== null ? $.model.olderHasMore : page.hasMore
      const all = mergeThreadMessages($.model.olderMessages, page.messages, [])
      if (!hasMore || all.length === 0) return $.model
      const before = all[0]?.id ?? 0
      return $.evolve({ loadingOlder: true }).run(
        FetchOlderThread.make({ threadId: $.props.threadId, before }),
      )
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
    ViewedLatest: ($, { upToId }) =>
      $.run(MarkChatRead.make({ threadId: $.props.threadId, upToId })),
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
              pendingReply(
                $.model.sentSeq,
                text,
                $.props.threadId,
                AsyncResult.isSuccess($.queries.thread)
                  ? Math.max(0, ...$.queries.thread.value.messages.map(message => message.id))
                  : 0,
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
      }).run(
        SendThreadReply.make(
          quoteId !== undefined
            ? { threadId: $.props.threadId, text, files, quoteId }
            : { threadId: $.props.threadId, text, files },
        ),
      )
    },
    SentReply: $ =>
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
    ClickedClose: $ => $.emit(ThreadPaneEvents.Closed()),
    ClickedOpenInChat: $ => $.emit(ThreadPaneEvents.OpenedInChat()),
    ClickedMarkDone: $ => $.emit(ThreadPaneEvents.MarkedDone()),
    ClickedReopen: $ => $.emit(ThreadPaneEvents.Reopened()),
  },
  view: (h, model) => {
    const variant = h.props.variant ?? 'split'
    const paneClass = variant === 'inbox' ? inboxPaneClassName : splitPaneClassName
    const threadResult = h.queries.thread
    const { page, starter, messages, replyCount } = extractThreadSummary(threadResult, model)
    const header = renderThreadHeader(
      h,
      buildThreadHeaderOpts(h.props, variant, starter, replyCount),
    )

    if (AsyncResult.isInitial(threadResult)) {
      return h.aside.attrs({ 'aria-label': 'Thread' }).class(paneClass).children(header)
    }
    if (AsyncResult.isFailure(threadResult) || page === null || starter === null) {
      return h.aside
        .attrs({ 'aria-label': 'Thread' })
        .class(paneClass)
        .children(
          header,
          h.div
            .class('m-auto p-6')
            .children(
              PageError(
                h,
                queryErrorMessage(threadResult, 'Failed to load thread'),
                ThreadMessage.RefreshRequested(),
              ),
            ),
        )
    }
    return renderThreadReadyAside(h, {
      paneClass,
      header,
      starter,
      replyCount,
      variant,
      model: buildThreadViewModel(page, starter, messages, model),
    })
  },
})

function extractThreadSummary(
  threadResult: AsyncResult.AsyncResult<ThreadPage, ApiError>,
  model: {
    readonly olderMessages: ReadonlyArray<ChatMessage>
    readonly pendingMessages: ReadonlyArray<PendingChatMessage>
  },
) {
  const page = AsyncResult.isSuccess(threadResult) ? threadResult.value : null
  const starter = page?.starter ?? null
  const messages = page
    ? mergeThreadMessages(model.olderMessages, page.messages, model.pendingMessages)
    : []
  const replyCount = starter ? Math.max(starter.replyCount ?? 0, messages.length) : 0
  return { page, starter, messages, replyCount }
}

function buildThreadHeaderOpts(
  props: {
    readonly archived?: boolean | undefined
    readonly showOpenInChat?: boolean | undefined
    readonly showMarkDone?: boolean | undefined
    readonly showReopen?: boolean | undefined
  },
  variant: 'split' | 'inbox',
  starter: ChatMessage | null,
  replyCount: number,
) {
  return {
    title: starter?.threadTitle?.trim() || 'Thread',
    replyCount,
    variant,
    archived: props.archived === true,
    showOpenInChat: props.showOpenInChat === true,
    showMarkDone: props.showMarkDone === true,
    showReopen: props.showReopen === true,
  }
}

function buildThreadViewModel(
  page: ThreadPage,
  starter: ChatMessage,
  messages: ReadonlyArray<ChatMessage>,
  model: {
    readonly olderHasMore: boolean | null
    readonly initialBoundary: number | null
    readonly scrollToEndSeq: number
    readonly scrolledUp: boolean
    readonly typingNow: number
    readonly dragging: boolean
    readonly text: string
    readonly files: ReadonlyArray<File>
    readonly sending: boolean
    readonly sendError: string | null
    readonly replyTo: ChatMessage | null
    readonly focusSeq: number
  },
) {
  const lastReadId = page.lastReadId ?? 0
  return {
    messages,
    hasMore: model.olderHasMore !== null ? model.olderHasMore : page.hasMore,
    lastReadId,
    initialBoundary: model.initialBoundary ?? lastReadId,
    scrollToEndSeq: model.scrollToEndSeq,
    scrolledUp: model.scrolledUp,
    typingUntil: page.typingThreadId === starter.id ? page.typingUntil : null,
    typingNow: model.typingNow,
    dragging: model.dragging,
    text: model.text,
    files: model.files,
    sending: model.sending,
    sendError: model.sendError,
    replyTo: model.replyTo,
    focusSeq: model.focusSeq,
  }
}

function renderThreadReadyAside(
  h: Html.H<typeof ThreadMessage.Type>,
  opts: {
    readonly paneClass: string
    readonly header: ReturnType<typeof renderThreadHeader>
    readonly starter: ChatMessage
    readonly replyCount: number
    readonly variant: 'split' | 'inbox'
    readonly model: {
      readonly messages: ReadonlyArray<ChatMessage>
      readonly hasMore: boolean
      readonly lastReadId: number
      readonly initialBoundary: number | null
      readonly scrollToEndSeq: number
      readonly scrolledUp: boolean
      readonly typingUntil: number | null
      readonly typingNow: number
      readonly dragging: boolean
      readonly text: string
      readonly files: ReadonlyArray<File>
      readonly sending: boolean
      readonly sendError: string | null
      readonly replyTo: ChatMessage | null
      readonly focusSeq: number
    }
  },
) {
  const { model, starter } = opts
  const typing = model.typingUntil !== null && model.typingUntil > model.typingNow
  const boundary = Math.min(model.initialBoundary ?? model.lastReadId, model.lastReadId)
  const firstUnreadId = model.messages.find(m => m.bot && m.id > 0 && m.id > boundary)?.id ?? null

  return h.aside
    .attrs({ 'aria-label': 'Thread' })
    .class(opts.paneClass)
    .children(
      h.div
        .class('relative flex min-h-0 flex-1 flex-col')
        .onMount(AttachImageDropZone().pipe(Mount.map(mapThreadDropEvent)))
        .children(
          model.dragging
            ? h.div
                .class(
                  'pointer-events-none absolute inset-2 z-20 grid place-items-center rounded-2xl border-2 border-dashed border-primary bg-background/90 text-sm font-medium',
                )
                .children('Drop images to attach')
            : null,
          opts.header,
          h.div.class('relative flex min-h-0 flex-1 flex-col').children(
            renderThreadTimeline(h, {
              starter,
              messages: model.messages,
              hasMore: model.hasMore,
              lastReadId: model.lastReadId,
              scrollToEndSeq: model.scrollToEndSeq,
              firstUnreadId,
              replyCount: opts.replyCount,
              dismiss: false,
              hasReply: model.replyTo !== null,
              hasFiles: model.files.length > 0,
            }),
            ChatComposerView(h, {
              composerName: 'thread',
              placeholder: 'Reply in thread…',
              text: model.text,
              files: model.files,
              sending: model.sending,
              typing,
              error: model.sendError,
              replyTo: model.replyTo,
              focusSeq: model.focusSeq,
              scrolledUp: model.scrolledUp,
              scrollToEndLabel: 'Scroll to the newest reply',
              onScrollToEnd: ThreadMessage.ClickedScrollToEnd(),
              onInput: value => ThreadMessage.UpdatedText({ value }),
              onFilesChosen: files => ThreadMessage.AddedFiles({ files }),
              onRemoveFile: index => ThreadMessage.RemovedFile({ index }),
              onCancelReply: ThreadMessage.CancelledReply(),
              onSubmit: ThreadMessage.Submitted(),
              onComposerEvent: mapThreadComposerEvent,
            }),
          ),
        ),
    )
}

function mapThreadScrollEvent(event: ChatScrollEvent) {
  switch (event._tag) {
    case 'Scrolled':
      return ThreadMessage.Scrolled({ scrolledUp: event.scrolledUp })
    case 'ReachedTop':
      return ThreadMessage.ReachedTop()
    case 'ViewedLatest':
      return ThreadMessage.ViewedLatest({ upToId: event.upToId })
  }
}

function mapThreadDropEvent(event: DropZoneEvent) {
  return event._tag === 'Dragging'
    ? ThreadMessage.SetDragging({ active: event.active })
    : ThreadMessage.AddedFiles({ files: event.files })
}

function mapThreadComposerEvent(event: ComposerInputEvent) {
  switch (event._tag) {
    case 'Submitted':
      return ThreadMessage.Submitted()
    case 'CancelledReply':
      return ThreadMessage.CancelledReply()
    case 'PastedFiles':
      return ThreadMessage.AddedFiles({ files: event.files })
  }
}

function renderThreadTimeline(
  h: Html.H<typeof ThreadMessage.Type>,
  opts: {
    readonly starter: ChatMessage
    readonly messages: ReadonlyArray<ChatMessage>
    readonly hasMore: boolean
    readonly lastReadId: number
    readonly scrollToEndSeq: number
    readonly firstUnreadId: number | null
    readonly replyCount: number
    readonly dismiss: boolean
    readonly hasReply: boolean
    readonly hasFiles: boolean
  },
) {
  const dividerLabel =
    opts.replyCount === 0
      ? 'Start a thread'
      : opts.replyCount === 1
        ? '1 reply'
        : `${opts.replyCount} replies`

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
        dismiss: opts.dismiss,
        scrollToEndSeq: opts.scrollToEndSeq,
      }).pipe(Mount.map(mapThreadScrollEvent)),
    )
    .children(
      h.div
        .class(
          cn(
            'mx-auto flex w-full max-w-2xl shrink-0 flex-col px-4 pt-4',
            floatingComposerPaddingClass(opts.hasReply, opts.hasFiles),
          ),
        )
        .children(
          h.div.class('mb-4 flex flex-col gap-3').children(
            h.div.class('group/msg flex flex-col gap-1.5').children(
              h.div
                .class('flex items-center gap-2 text-[13px] text-muted-foreground md:text-xs')
                .children(
                  h.span
                    .class('font-medium text-foreground')
                    .children(opts.starter.bot ? 'Blob-1' : 'You'),
                  h.span.children(formatShortTime(opts.starter.createdAt)),
                ),
              h.div.class('flex max-w-full flex-col items-start').children(
                MessageBubble(h, {
                  message: opts.starter,
                  onReply: message => ThreadMessage.StartedReply({ message }),
                }),
              ),
            ),
            h.div
              .class('flex items-center gap-3 pt-1')
              .children(
                h.span
                  .class('shrink-0 text-[13px] font-medium text-muted-foreground md:text-xs')
                  .children(dividerLabel),
                h.div.class('h-px flex-1 bg-border/70'),
              ),
          ),
          h.ol
            .attrs({ 'aria-label': 'Thread replies', 'aria-live': 'polite' })
            .class('flex flex-col')
            .children(
              opts.messages.flatMap((message, index, items) => {
                const showNew = opts.firstUnreadId === message.id
                const grouped = items[index - 1]?.bot === message.bot && !showNew
                const row = h.li
                  .key(String(message.id))
                  .class(
                    cn(
                      'group/msg flex max-w-[88%] flex-col gap-1 first:mt-0',
                      grouped ? 'mt-1.5' : 'mt-4',
                      message.bot ? 'self-start items-start' : 'self-end items-end',
                    ),
                  )
                  .children(
                    MessageBubble(h, {
                      message,
                      onReply: m => ThreadMessage.StartedReply({ message: m }),
                    }),
                  )
                return showNew ? [NewDivider(h), row] : [row]
              }),
            ),
        ),
    )
}

function renderThreadHeader(
  h: Html.H<typeof ThreadMessage.Type>,
  options: {
    readonly title: string
    readonly replyCount: number
    readonly variant: 'split' | 'inbox'
    readonly archived: boolean
    readonly showOpenInChat: boolean
    readonly showMarkDone: boolean
    readonly showReopen: boolean
  },
) {
  const countLabel =
    options.replyCount === 0
      ? null
      : options.replyCount === 1
        ? '1 reply'
        : `${options.replyCount} replies`

  return h.header
    .class(
      'flex h-[52px] shrink-0 items-center gap-1.5 border-b border-border/70 bg-background px-2 md:h-11 md:gap-2 md:px-3.5',
    )
    .children(
      h.button
        .attrs({
          type: 'button',
          'aria-label': options.variant === 'inbox' ? 'Back to Inbox' : 'Back to chat',
        })
        .class(
          cn(
            'grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:hidden',
            focusRingClassName,
          ),
        )
        .on('click', ThreadMessage.ClickedClose())
        .children(ChevronLeftIcon(h, { className: 'size-5' })),
      MessageSquareIcon(h, {
        className: 'hidden size-3.5 shrink-0 text-muted-foreground md:block',
      }),
      h.div
        .class('flex min-w-0 flex-1 items-baseline gap-2')
        .children(
          h.h2
            .class(
              'truncate text-[17px] font-semibold tracking-[-0.01em] text-foreground md:text-[13px] md:font-medium',
            )
            .children(options.title),
          countLabel
            ? h.span
                .class('shrink-0 text-[13px] text-muted-foreground tabular-nums md:text-xs')
                .children(countLabel)
            : null,
        ),
      options.variant !== 'inbox'
        ? TipButton(h, {
            key: 'close-thread',
            props: {
              tip: 'Close thread',
              ariaLabel: 'Close thread',
              icon: 'x',
              variant: 'ghost',
              size: 'icon-sm',
              className: 'hidden shrink-0 md:inline-flex',
              iconClassName: 'size-4',
              side: 'left',
              sideOffset: 8,
            },
            onEmit: { Clicked: () => ThreadMessage.ClickedClose() },
          })
        : h.div.class('flex shrink-0 items-center gap-1').children(
            options.showOpenInChat
              ? h.button
                  .attrs({ type: 'button' })
                  .class(
                    buttonClass({
                      variant: 'ghost',
                      size: 'xs',
                      className:
                        'h-9 shrink-0 gap-1 rounded-full px-3 text-[13px] text-muted-foreground hover:text-foreground md:h-7 md:rounded-[7px] md:px-2 md:text-xs',
                    }),
                  )
                  .on('click', ThreadMessage.ClickedOpenInChat())
                  .children(
                    h.span.class('hidden sm:inline').children('Open in chat'),
                    h.span.class('sm:hidden').children('Chat'),
                    ArrowUpRightIcon(h, { className: 'size-3.5' }),
                  )
              : null,
            options.archived && options.showReopen
              ? h.button
                  .attrs({ type: 'button' })
                  .class(
                    buttonClass({
                      variant: 'outline',
                      size: 'sm',
                      className:
                        'h-9 shrink-0 rounded-full px-3.5 text-[14px] md:h-7 md:rounded-[7px] md:px-2.5 md:text-xs',
                    }),
                  )
                  .on('click', ThreadMessage.ClickedReopen())
                  .children(
                    RotateCcwIcon(h, { className: 'size-4 md:size-3.5', strokeWidth: 1.75 }),
                    'Reopen',
                  )
              : !options.archived && options.showMarkDone
                ? TipButton(h, {
                    key: 'thread-done',
                    props: {
                      tip: 'Done',
                      ariaLabel: 'Mark as done',
                      icon: 'check',
                      variant: 'ghost',
                      size: 'icon-sm',
                      className: 'shrink-0',
                      iconClassName: 'size-4',
                      side: 'left',
                      sideOffset: 8,
                    },
                    onEmit: { Clicked: () => ThreadMessage.ClickedMarkDone() },
                  })
                : null,
          ),
    )
}
