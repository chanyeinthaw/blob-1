import { Schema } from 'effect'
import { EmptyPayload, OkReply } from './shared.ts'

export const OpenUISurface = Schema.Struct({
  component: Schema.Literal('OpenUI'),
  title: Schema.NonEmptyString.check(Schema.isMaxLength(100)),
  storage: Schema.optional(Schema.NonEmptyString),
})
export const Surface = OpenUISurface
export type Surface = typeof Surface.Type
export const SecretRequestSurface = Schema.Struct({
  component: Schema.Literal('SecretRequest'),
  request: Schema.String,
  name: Schema.String,
  label: Schema.String,
})
export const ChatSurface = Schema.Union([Surface, SecretRequestSurface])
export type ChatSurface = typeof ChatSurface.Type

export const ChatImage = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{16}\.(?:jpeg|png|webp|gif)$/),
)
export const maxChatImages = 20
const images = Schema.optional(Schema.Array(ChatImage).check(Schema.isMaxLength(maxChatImages)))

export const WebAttachmentId = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{32}\.(?:jpeg|png|webp|gif|bin)$/),
)
export const WebAttachment = Schema.Struct({
  id: WebAttachmentId,
  name: Schema.NonEmptyString,
  size: Schema.Finite,
  mime: Schema.String,
})
export type WebAttachment = typeof WebAttachment.Type
const files = Schema.optional(Schema.Array(WebAttachment))

export const ChatQuote = Schema.Struct({
  id: Schema.Int,
  bot: Schema.Boolean,
  home: Schema.Boolean,
  title: Schema.optional(Schema.NullOr(Schema.String)),
  text: Schema.String,
  createdAt: Schema.Finite,
})
export type ChatQuote = typeof ChatQuote.Type

export const ChatMessage = Schema.Struct({
  id: Schema.Finite,
  bot: Schema.Boolean,
  images,
  ui: Schema.optional(ChatSurface),
  text: Schema.String,
  group: Schema.optional(Schema.NullOr(Schema.String)),
  quote: Schema.optional(Schema.NullOr(ChatQuote)),
  createdAt: Schema.Finite,
})
export type ChatMessage = typeof ChatMessage.Type

export const ChatPage = Schema.Struct({
  messages: Schema.Array(ChatMessage),
  hasMore: Schema.Boolean,
  working: Schema.Boolean,
  workingTasks: Schema.optional(Schema.Finite),
  typingUntil: Schema.NullOr(Schema.Finite),
})
export type ChatPage = typeof ChatPage.Type

export const InboxItem = Schema.Struct({
  id: Schema.Finite,
  bot: Schema.Boolean,
  title: Schema.optional(Schema.NullOr(Schema.String)),
  images,
  files,
  ui: Schema.optional(ChatSurface),
  text: Schema.String,
  group: Schema.optional(Schema.NullOr(Schema.String)),
  createdAt: Schema.Finite,
  readAt: Schema.NullOr(Schema.Finite),
  replyCount: Schema.Finite,
})
export type InboxItem = typeof InboxItem.Type

export const InboxPage = Schema.Struct({
  items: Schema.Array(InboxItem),
  hasMore: Schema.Boolean,
  unreadCount: Schema.Finite,
})
export type InboxPage = typeof InboxPage.Type

export const chatRequests = {
  'chat.history': {
    request: Schema.Struct({
      before: Schema.optional(Schema.Finite),
      limit: Schema.optional(Schema.Finite),
    }),
    reply: ChatPage,
  },
  'chat.surface': {
    request: Schema.Struct({ id: Schema.Int }),
    reply: Schema.Struct({ content: Schema.String, storage: Schema.NonEmptyString }),
  },
  'chat.invoke': {
    request: Schema.Struct({
      id: Schema.Int,
      method: Schema.Literals(['kv.get', 'kv.list', 'kv.set', 'kv.delete', 'query', 'mutation']),
      args: Schema.JsonObject,
    }),
    reply: Schema.Json,
  },
  'chat.send': {
    request: Schema.Struct({
      text: Schema.String,
      images,
      quoteId: Schema.optional(Schema.Int),
    }),
    reply: OkReply,
  },
  'inbox.list': {
    request: Schema.Struct({
      before: Schema.optional(Schema.Finite),
      limit: Schema.optional(Schema.Finite),
    }),
    reply: InboxPage,
  },
  'inbox.get': {
    request: Schema.Struct({ id: Schema.Int }),
    reply: Schema.Struct({ item: Schema.NullOr(InboxItem) }),
  },
  'inbox.read': {
    request: Schema.Struct({ id: Schema.Int }),
    reply: OkReply,
  },
  'inbox.readAll': {
    request: EmptyPayload,
    reply: OkReply,
  },
} as const
