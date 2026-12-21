import { ChatSurface, WebAttachment } from '@blob-1/contracts'
import { Effect, Option, Schema } from 'effect'
import { WorkspaceStore } from '@blob-1/storage/workspace'
import {
  MessengerStore,
  type InboxMessageRow,
  type LatestNotificationRow,
  type UnreadThreadRow,
  type WebMessageRow,
} from '@blob-1/storage/messenger'
import { changed, now, ok, problem } from '@blob-1/shared'
import { json, stringList } from '@blob-1/shared/encoding'
import { str } from '@blob-1/shared/arguments'
import { expandShares, secretRequest } from '@blob-1/secrets'
import {
  decodeOptionalStrings,
  encodeOutboundFiles,
  readOutboundFiles,
  storeAttachments,
  type EncodedOutboundFile,
} from './files.ts'
import { Presence } from './presence.ts'
import { readPushInactiveTimeout, sendWebPush } from './push.ts'

const chatUi = Schema.decodeUnknownEffect(Schema.fromJsonString(ChatSurface))
const storedAttachments = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(WebAttachment)),
)

const decodeStoredUi = Effect.fn('WebChat.decodeUi')(function* (descriptor: string | null) {
  if (!descriptor) return undefined
  return Option.getOrUndefined(yield* Effect.option(chatUi(descriptor)))
})

const emptyFiles: readonly WebAttachment[] = []

const decodeStoredFiles = Effect.fn('WebInbox.decodeFiles')(function* (files: string | null) {
  if (!files) return emptyFiles
  return Option.getOrElse(yield* Effect.option(storedAttachments(files)), () => emptyFiles)
})

const rowQuote = (row: WebMessageRow) =>
  row.quoteId !== null &&
  row.quoteBot !== null &&
  row.quoteHome !== null &&
  row.quoteText !== null &&
  row.quoteCreatedAt !== null
    ? {
        id: row.quoteId,
        bot: !!row.quoteBot,
        home: !!row.quoteHome,
        title: row.quoteTitle,
        text: row.quoteText,
        createdAt: row.quoteCreatedAt,
      }
    : null

const toChatMessage = Effect.fn('WebChat.message')(function* (row: WebMessageRow) {
  const ui = yield* decodeStoredUi(row.descriptor)
  const message = {
    id: row.id,
    text: row.text,
    createdAt: row.createdAt,
    threadId: row.threadId,
    threadTitle: row.threadTitle,
    replyCount: row.replyCount,
    unreadCount: row.unreadCount,
    lastReplyAt: row.lastReplyAt,
    quote: rowQuote(row),
    bot: !!row.bot,
    images: row.names ? yield* stringList(row.names) : [],
  }
  return ui ? { ...message, ui } : message
})

const cleanPreview = (text: string, maxLen = 140) => {
  const cleaned = text
    .replace(/\[share:[\w-]+\]/g, '[private]')
    .replace(/[*_`~#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length <= maxLen) return cleaned
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`
}

const toInboxItem = Effect.fn('WebInbox.item')(function* (row: InboxMessageRow) {
  const ui = yield* decodeStoredUi(row.descriptor)
  const files = yield* decodeStoredFiles(row.files)
  const item = {
    id: row.id,
    kind: 'notify' as const,
    title: row.title,
    text: row.text,
    createdAt: row.createdAt,
    readAt: row.seenAt,
    replyCount: row.replyCount,
    archived: row.readAt !== null,
    bot: !!row.bot,
    images: row.names ? yield* stringList(row.names) : [],
  }
  const withFiles = files.length ? { ...item, files } : item
  return ui ? { ...withFiles, ui } : withFiles
})

const toThreadInboxItem = (row: UnreadThreadRow, archived = false) => ({
  id: row.id,
  kind: 'thread' as const,
  bot: true,
  title: row.title?.trim() || cleanPreview(row.starterText, 80) || 'Thread',
  text: row.latestText,
  createdAt: row.latestAt,
  readAt: row.unreadCount > 0 ? null : row.latestAt,
  replyCount: row.replyCount,
  unreadCount: row.unreadCount,
  archived,
  images: emptyImages,
})

const notificationTarget = (row: LatestNotificationRow) => {
  if (row.home) {
    return {
      kind: 'notify' as const,
      title: row.title?.trim() || 'Blob-1',
      url: `/inbox/${row.id}`,
    }
  }
  if (row.threadId !== null) {
    return {
      kind: 'thread' as const,
      title: row.threadTitle?.trim() || 'Thread reply',
      url: `/t/${row.threadId}`,
    }
  }
  return {
    kind: 'chat' as const,
    title: 'Blob-1',
    url: '/',
  }
}

const toNotificationPreview = Effect.fn('WebChat.notificationPreview')(function* (
  row: LatestNotificationRow,
) {
  const ui = yield* decodeStoredUi(row.descriptor)
  const uiFallback = ui ? ui.label : ''
  const body = cleanPreview(row.text) || uiFallback || 'New message'
  return {
    id: row.id,
    body,
    ...notificationTarget(row),
  }
})

const validateTitle = (title: string | null) => {
  if (title === null) return Effect.succeed(null)
  const trimmed = title.trim()
  if (!trimmed) return Effect.succeed(null)
  return Array.from(trimmed).length <= 120
    ? Effect.succeed(trimmed)
    : Effect.fail(problem('Title exceeds 120 characters'))
}
const validateMessage = (body: string, hasUi: boolean, hasImages: boolean, hasFiles: boolean) =>
  (!body.trim() && !hasUi && !hasImages && !hasFiles) || Array.from(body).length > 20000
    ? Effect.fail(problem('Supply text up to 20000 characters, files, or images'))
    : Effect.void

type AttachError = Effect.Error<ReturnType<WorkspaceStore['Service']['attachSurface']>>

interface AttachedSurface {
  readonly attach: (id: number) => Effect.Effect<void, AttachError, WorkspaceStore>
}

interface WebMessageOptions {
  readonly bot?: boolean
  readonly title?: string | null
  readonly ui?: AttachedSurface | undefined
  readonly images?: readonly string[]
  readonly files?: readonly WebAttachment[]
  readonly home?: boolean
  readonly quoteId?: number | null
  readonly threadId?: number | null
}
const attachExtras = Effect.fn('webMessage.attach')(function* (
  id: number,
  images: readonly string[],
  files: readonly WebAttachment[],
  ui: AttachedSurface | undefined,
) {
  const db = yield* MessengerStore
  if (images.length) yield* db.attachImages(id, yield* json(images))
  if (files.length) yield* db.attachFiles(id, yield* json(files))
  if (ui) yield* ui.attach(id)
})

const normalizeMessageOptions = (options: WebMessageOptions) => ({
  bot: options.bot ?? true,
  images: options.images ?? emptyImages,
  files: options.files ?? emptyFiles,
  home: options.home ?? false,
  quoteId: options.quoteId ?? null,
  threadId: options.threadId ?? null,
  title: options.title ?? null,
  ui: options.ui,
})

const emptyImages: readonly string[] = []

const notifyPush = Effect.fn('webMessage.push')(function* (
  id: number,
  text: string,
  title: string | null,
  home: boolean,
  threadId: number | null,
) {
  const presence = yield* Presence
  const timeoutSeconds = yield* readPushInactiveTimeout()
  if (yield* presence.hasActiveClient(timeoutSeconds)) return
  const db = yield* MessengerStore
  const body = cleanPreview(text) || 'New message'
  if (home) {
    yield* sendWebPush({
      title: title?.trim() || 'Blob-1',
      body,
      url: `/inbox/${id}`,
      tag: `blob-1-${id}`,
    }).pipe(Effect.ignore, Effect.forkDetach)
    return
  }
  if (threadId !== null) {
    const [starter] = yield* db.message(threadId)
    yield* sendWebPush({
      title: starter?.title?.trim() || 'Thread reply',
      body,
      url: `/t/${threadId}`,
      tag: `blob-1-${id}`,
    }).pipe(Effect.ignore, Effect.forkDetach)
    return
  }
  yield* sendWebPush({
    title: 'Blob-1',
    body,
    url: '/',
    tag: `blob-1-${id}`,
  }).pipe(Effect.ignore, Effect.forkDetach)
})

export const webMessage = Effect.fn('webMessage')(function* (
  body: string,
  options: WebMessageOptions = {},
) {
  const opts = normalizeMessageOptions(options)
  const title = yield* validateTitle(opts.title)
  yield* validateMessage(body, opts.ui !== undefined, opts.images.length > 0, opts.files.length > 0)
  const db = yield* MessengerStore
  const text = opts.bot ? yield* expandShares(body) : body
  const id = yield* db.transaction(
    Effect.gen(function* () {
      const [row] = yield* db.saveMessage(
        Number(opts.bot),
        text,
        yield* now,
        Number(opts.home),
        opts.quoteId,
        title,
        opts.threadId,
      )
      if (!row) return yield* problem('Failed to save message')
      yield* attachExtras(row.id, opts.images, opts.files, opts.ui)
      if (!opts.bot && !opts.home) {
        yield* db.markChatRead(opts.threadId ?? 0, row.id)
      }
      return row.id
    }),
  )
  yield* changed(opts.home ? 'inbox' : 'chat')
  if (!opts.home && opts.threadId !== null) yield* changed('inbox')
  if (opts.bot) yield* notifyPush(id, text, title, opts.home, opts.threadId)
  return id
})
export const secretForm = Effect.fn('WebChat.secretForm')(function* (
  name: string,
  label: string,
  threadId: number | null = null,
) {
  const { id: request } = yield* secretRequest(name, label)
  const descriptor = yield* json({
    component: 'SecretRequest',
    request,
    name,
    label,
  } satisfies ChatSurface)
  const db = yield* WorkspaceStore
  const id = yield* webMessage('', {
    threadId,
    ui: {
      attach: message => db.attachSurface(message, descriptor, null),
    },
  })
  return 'Posted secret form m' + id + '. An event follows when the user submits it.'
})
const homeText = (title: string | null, text: string) => {
  const body = text.trim().replace(/\[share:[\w-]+\]/g, '[private]')
  const heading = title?.trim()
  if (heading && body) return `**${heading}**\n${body}`
  if (body) return body
  return heading || undefined
}

const mentionList = Schema.is(Schema.Array(Schema.String))
const hasFiles = (files: Schema.Json | undefined) => Array.isArray(files) && files.length > 0
export const sendMessage = Effect.fn('WebChat.send')(function* (
  p: Schema.JsonObject,
  threadId: number | null = null,
) {
  const text = str(p, 'text')
  if (hasFiles(p.files)) return yield* problem('Web chat cannot send files')
  return yield* webMessage(text, {
    home: false,
    threadId,
  })
})
export const notifyMessage = Effect.fn('WebChat.notify')(function* (
  p: Schema.JsonObject,
  notifyHome: (
    message: number,
    text: string,
    mention: readonly string[],
    files: readonly EncodedOutboundFile[],
  ) => Effect.Effect<void>,
) {
  const text = str(p, 'text')
  const filePaths = yield* decodeOptionalStrings(p.files, 'files')
  const read = yield* readOutboundFiles(filePaths)
  const files = yield* storeAttachments(read)
  const title = p.title === undefined ? null : str(p, 'title')
  const id = yield* webMessage(text, {
    title,
    files,
    home: true,
  })
  const notification = homeText(title, text)
  const outbound = encodeOutboundFiles(read)
  if (notification || outbound.length) {
    yield* notifyHome(id, notification ?? '', mentionList(p.mention) ? p.mention : [], outbound)
  }
  return 'Notified m' + id
})
export const webHistory = Effect.fn('webHistory')(function* (
  before = Number.MAX_SAFE_INTEGER,
  limit = 50,
) {
  const db = yield* MessengerStore
  const size = Math.max(1, Math.min(limit, 200))
  const rows = yield* db.history(before, size + 1)
  const [cursor] = yield* db.readCursor(0)
  const [unread] = yield* db.unreadMainChatCount()
  return {
    messages: yield* Effect.forEach(rows.slice(0, size).toReversed(), toChatMessage),
    hasMore: rows.length > size,
    lastReadId: cursor?.lastReadId ?? 0,
    unreadCount: unread?.count ?? 0,
  }
})
export const webThreadHistory = Effect.fn('webThreadHistory')(function* (
  threadId: number,
  before = Number.MAX_SAFE_INTEGER,
  limit = 50,
) {
  const db = yield* MessengerStore
  const size = Math.max(1, Math.min(limit, 200))
  const rows = yield* db.threadHistory(threadId, before, size + 1)
  return {
    messages: yield* Effect.forEach(rows.slice(0, size).toReversed(), toChatMessage),
    hasMore: rows.length > size,
  }
})
export const webThread = Effect.fn('webThread')(function* (
  threadId: number,
  before = Number.MAX_SAFE_INTEGER,
  limit = 50,
) {
  const db = yield* MessengerStore
  const [raw] = yield* db.chatMessage(threadId)
  if (!raw) return yield* problem('Thread not found')
  const starterRow = raw.threadId === null ? raw : (yield* db.chatMessage(raw.threadId))[0]
  if (!starterRow) return yield* problem('Thread not found')
  const page = yield* webThreadHistory(starterRow.id, before, limit)
  const [cursor] = yield* db.readCursor(starterRow.id)
  return {
    starter: yield* toChatMessage(starterRow),
    messages: page.messages,
    hasMore: page.hasMore,
    lastReadId: cursor?.lastReadId ?? 0,
  }
})
const cursorUpToDate = (
  existing: { readonly lastReadId: number; readonly dismissedId: number } | undefined,
  upToId: number,
  shouldDismiss: boolean,
) => {
  const readDone = (existing?.lastReadId ?? 0) >= upToId
  const dismissDone = !shouldDismiss || (existing?.dismissedId ?? 0) >= upToId
  return readDone && dismissDone
}

export const markChatRead = Effect.fn('markChatRead')(function* (
  threadId: number | null,
  upToId: number,
  dismiss = false,
) {
  const db = yield* MessengerStore
  const key = threadId ?? 0
  const [existing] = yield* db.readCursor(key)
  const shouldDismiss = dismiss && threadId !== null
  if (cursorUpToDate(existing, upToId, shouldDismiss)) return ok
  yield* shouldDismiss ? db.dismissThread(key, upToId) : db.markChatRead(key, upToId)
  yield* changed('chat')
  if (threadId !== null) yield* changed('inbox')
  return ok
})
export const webUnreadSummary = Effect.fn('webUnreadSummary')(function* () {
  const db = yield* MessengerStore
  const [main] = yield* db.unreadMainChatCount()
  const [notify] = yield* db.unreadInboxCount()
  const [threads] = yield* db.unreadThreadCount()
  const [latestRow] = yield* db.latestBotNotification()
  return {
    mainUnread: main?.count ?? 0,
    inboxUnread: (notify?.count ?? 0) + (threads?.count ?? 0),
    latest: latestRow ? yield* toNotificationPreview(latestRow) : null,
  }
})
const searchInbox = Effect.fn('webInbox.search')(function* (query: string, limit: number) {
  const db = yield* MessengerStore
  const needle = query.trim().toLowerCase()
  const [notifyRows, threadRows, [notifyUnread], [threadUnread]] = yield* Effect.all([
    db.searchInboxNotify(needle, limit),
    db.searchInboxThreads(needle, limit),
    db.unreadInboxCount(),
    db.unreadThreadCount(),
  ])
  const notifyItems = yield* Effect.forEach(notifyRows, toInboxItem)
  const threadItems = threadRows.map(row => toThreadInboxItem(row, row.dismissedId >= row.latestId))
  const items = [...threadItems, ...notifyItems]
    .toSorted((a, b) => b.createdAt - a.createdAt || b.id - a.id)
    .slice(0, limit)
  return {
    items,
    hasMore: false,
    unreadCount: (notifyUnread?.count ?? 0) + (threadUnread?.count ?? 0),
  }
})

const loadInboxThreads = Effect.fn('webInbox.threads')(function* (before: number, isDone: boolean) {
  if (before !== Number.MAX_SAFE_INTEGER) return []
  const db = yield* MessengerStore
  const rows = isDone ? yield* db.doneThreads() : yield* db.inboxThreads()
  return rows.map(row => toThreadInboxItem(row, isDone))
})

const fetchInboxNotify = Effect.fn('webInbox.notify')(function* (
  before: number,
  size: number,
  isDone: boolean,
) {
  const db = yield* MessengerStore
  const rows = isDone ? yield* db.doneInbox(before, size + 1) : yield* db.inbox(before, size + 1)
  const items = yield* Effect.forEach(rows.slice(0, size), toInboxItem)
  return { items, hasMore: rows.length > size }
})

export const webInbox = Effect.fn('webInbox')(function* (
  before = Number.MAX_SAFE_INTEGER,
  limit = 50,
  status: 'open' | 'done' | 'all' = 'open',
  query?: string,
) {
  const size = Math.max(1, Math.min(limit, 200))
  if (query?.trim()) return yield* searchInbox(query, size)
  const db = yield* MessengerStore
  const isDone = status === 'done'
  const [notify, threadItems, [notifyUnread], [threadUnread]] = yield* Effect.all([
    fetchInboxNotify(before, size, isDone),
    loadInboxThreads(before, isDone),
    db.unreadInboxCount(),
    db.unreadThreadCount(),
  ])
  const items = [...threadItems, ...notify.items].toSorted(
    (a, b) => b.createdAt - a.createdAt || b.id - a.id,
  )
  return {
    items,
    hasMore: notify.hasMore,
    unreadCount: (notifyUnread?.count ?? 0) + (threadUnread?.count ?? 0),
  }
})
export const webInboxItem = Effect.fn('webInboxItem')(function* (id: number) {
  const db = yield* MessengerStore
  const [row] = yield* db.inboxItem(id)
  if (row) return { item: yield* toInboxItem(row) }
  const [threadRow] = yield* db.unreadThreadById(id)
  return {
    item: threadRow
      ? toThreadInboxItem(threadRow, threadRow.dismissedId >= threadRow.latestId)
      : null,
  }
})
export const markInboxSeen = Effect.fn('markInboxSeen')(function* (id: number) {
  const db = yield* MessengerStore
  const [msg] = yield* db.message(id)
  if (!msg) return ok
  if (msg.home) {
    yield* db.markInboxSeen(id, yield* now)
  } else {
    const [latest] = yield* db.threadMaxId(id)
    yield* db.markChatRead(id, Math.max(id, latest?.id ?? 0))
    yield* changed('chat')
  }
  yield* changed('inbox')
  return ok
})
export const markInboxRead = Effect.fn('markInboxRead')(function* (id: number) {
  const db = yield* MessengerStore
  const [msg] = yield* db.message(id)
  if (!msg) return ok
  if (msg.home) {
    yield* db.markInboxRead(id, yield* now)
    yield* changed('inbox')
    return ok
  }
  const [latest] = yield* db.threadMaxId(id)
  yield* db.dismissThread(id, Math.max(id, latest?.id ?? 0))
  yield* changed('inbox')
  yield* changed('chat')
  return ok
})
export const reopenInboxItem = Effect.fn('reopenInboxItem')(function* (id: number) {
  const db = yield* MessengerStore
  const [msg] = yield* db.message(id)
  if (!msg) return ok
  if (msg.home) {
    yield* db.reopenInbox(id)
    yield* changed('inbox')
    return ok
  }
  yield* db.reopenThread(id)
  yield* changed('inbox')
  yield* changed('chat')
  return ok
})
export const markAllInboxRead = Effect.fn('markAllInboxRead')(function* () {
  const db = yield* MessengerStore
  yield* db.markAllInboxRead(yield* now)
  yield* db.dismissAllThreads()
  yield* changed('inbox')
  yield* changed('chat')
  return ok
})
