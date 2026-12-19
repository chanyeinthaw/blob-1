import { prepareSurface, type PreparedSurface } from '@blob-1/workspace/surfaces'
import { ChatSurface, WebAttachment } from '@blob-1/contracts'
import { Effect, Option, Schema } from 'effect'
import { WorkspaceStore } from '@blob-1/storage/workspace'
import { MessengerStore, type InboxMessageRow, type WebMessageRow } from '@blob-1/storage/messenger'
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
    group: row.group,
    quote: rowQuote(row),
    bot: !!row.bot,
    images: row.names ? yield* stringList(row.names) : [],
  }
  return ui ? { ...message, ui } : message
})

const toInboxItem = Effect.fn('WebInbox.item')(function* (row: InboxMessageRow) {
  const ui = yield* decodeStoredUi(row.descriptor)
  const files = yield* decodeStoredFiles(row.files)
  const item = {
    id: row.id,
    title: row.title,
    text: row.text,
    createdAt: row.createdAt,
    group: row.group,
    readAt: row.readAt,
    replyCount: row.replyCount,
    bot: !!row.bot,
    images: row.names ? yield* stringList(row.names) : [],
  }
  const withFiles = files.length ? { ...item, files } : item
  return ui ? { ...withFiles, ui } : withFiles
})

const validateGroup = (group: string | null) =>
  group === null || /^[\w-]{1,64}$/.test(group)
    ? Effect.void
    : Effect.fail(problem('Use a group key of up to 64 letters, digits, - or _'))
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
    ? Effect.fail(problem('Supply text up to 20000 characters, files, images or a UI'))
    : Effect.void

interface WebMessageOptions {
  readonly bot?: boolean
  readonly title?: string | null
  readonly ui?: PreparedSurface | undefined
  readonly images?: readonly string[]
  readonly files?: readonly WebAttachment[]
  readonly group?: string | null
  readonly home?: boolean
  readonly quoteId?: number | null
}
const attachExtras = Effect.fn('webMessage.attach')(function* (
  id: number,
  images: readonly string[],
  files: readonly WebAttachment[],
  ui: PreparedSurface | undefined,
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
  group: options.group ?? null,
  home: options.home ?? false,
  quoteId: options.quoteId ?? null,
  title: options.title ?? null,
  ui: options.ui,
})

const emptyImages: readonly string[] = []

export const webMessage = Effect.fn('webMessage')(function* (
  body: string,
  options: WebMessageOptions = {},
) {
  const opts = normalizeMessageOptions(options)
  yield* validateGroup(opts.group)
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
        opts.group,
        Number(opts.home),
        opts.quoteId,
        title,
      )
      if (!row) return yield* problem('Failed to save message')
      yield* attachExtras(row.id, opts.images, opts.files, opts.ui)
      return row.id
    }),
  )
  yield* changed(opts.home ? 'inbox' : 'chat')
  return id
})
export const secretForm = Effect.fn('WebChat.secretForm')(function* (name: string, label: string) {
  const { id: request } = yield* secretRequest(name, label)
  const descriptor = yield* json({
    component: 'SecretRequest',
    request,
    name,
    label,
  } satisfies ChatSurface)
  const db = yield* WorkspaceStore
  const id = yield* webMessage('', {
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
export const sendMessage = Effect.fn('WebChat.send')(function* (p: Schema.JsonObject) {
  const text = str(p, 'text')
  if (hasFiles(p.files)) return yield* problem('Web chat cannot send files')
  const ui = p.ui === undefined ? undefined : yield* prepareSurface(p.ui)
  const id = yield* webMessage(text, {
    ui,
    group: p.group === undefined ? null : str(p, 'group'),
    home: false,
  })
  return 'Sent m' + id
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
  const ui = p.ui === undefined ? undefined : yield* prepareSurface(p.ui)
  const title = p.title === undefined ? null : str(p, 'title')
  const id = yield* webMessage(text, {
    title,
    ui,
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
  return {
    messages: yield* Effect.forEach(rows.slice(0, size).toReversed(), toChatMessage),
    hasMore: rows.length > size,
  }
})
export const webInbox = Effect.fn('webInbox')(function* (
  before = Number.MAX_SAFE_INTEGER,
  limit = 50,
) {
  const db = yield* MessengerStore
  const size = Math.max(1, Math.min(limit, 200))
  const rows = yield* db.inbox(before, size + 1)
  const [unread] = yield* db.unreadInboxCount()
  return {
    items: yield* Effect.forEach(rows.slice(0, size), toInboxItem),
    hasMore: rows.length > size,
    unreadCount: unread?.count ?? 0,
  }
})
export const webInboxItem = Effect.fn('webInboxItem')(function* (id: number) {
  const db = yield* MessengerStore
  const [row] = yield* db.inboxItem(id)
  return { item: row ? yield* toInboxItem(row) : null }
})
export const markInboxRead = Effect.fn('markInboxRead')(function* (id: number) {
  const db = yield* MessengerStore
  yield* db.markInboxRead(id, yield* now)
  yield* changed('inbox')
  return ok
})
export const markAllInboxRead = Effect.fn('markAllInboxRead')(function* () {
  const db = yield* MessengerStore
  yield* db.markAllInboxRead(yield* now)
  yield* changed('inbox')
  return ok
})
