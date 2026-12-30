import { Schema } from 'effect'
import { EmptyPayload, OkReply } from './shared.ts'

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
  /** It was deleted since. */
  deleted: Schema.optional(Schema.Boolean),
  /** Only the file was removed, and what is known of it can still be read. */
  known: Schema.optional(Schema.Boolean),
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
  files,
  failure: Schema.optional(Schema.String),
  text: Schema.String,
  threadId: Schema.optional(Schema.NullOr(Schema.Int)),
  threadTitle: Schema.optional(Schema.NullOr(Schema.String)),
  replyCount: Schema.optional(Schema.Finite),
  unreadCount: Schema.optional(Schema.Finite),
  lastReplyAt: Schema.optional(Schema.NullOr(Schema.Finite)),
  quote: Schema.optional(Schema.NullOr(ChatQuote)),
  createdAt: Schema.Finite,
})
export type ChatMessage = typeof ChatMessage.Type

export const ChatPage = Schema.Struct({
  messages: Schema.Array(ChatMessage),
  hasMore: Schema.Boolean,
  lastReadId: Schema.optional(Schema.Finite),
  unreadCount: Schema.optional(Schema.Finite),
  working: Schema.Boolean,
  workingTasks: Schema.optional(Schema.Finite),
  runningJobs: Schema.optional(Schema.Finite),
  typingUntil: Schema.NullOr(Schema.Finite),
  typingThreadId: Schema.optional(Schema.NullOr(Schema.Int)),
})
export type ChatPage = typeof ChatPage.Type

export const ThreadPage = Schema.Struct({
  starter: ChatMessage,
  messages: Schema.Array(ChatMessage),
  hasMore: Schema.Boolean,
  lastReadId: Schema.optional(Schema.Finite),
  working: Schema.Boolean,
  workingTasks: Schema.optional(Schema.Finite),
  runningJobs: Schema.optional(Schema.Finite),
  typingUntil: Schema.NullOr(Schema.Finite),
  typingThreadId: Schema.optional(Schema.NullOr(Schema.Int)),
})
export type ThreadPage = typeof ThreadPage.Type

export const InboxItemKind = Schema.Literals(['notify', 'thread'])
export type InboxItemKind = typeof InboxItemKind.Type

export const InboxItem = Schema.Struct({
  id: Schema.Finite,
  kind: InboxItemKind,
  bot: Schema.Boolean,
  title: Schema.optional(Schema.NullOr(Schema.String)),
  images,
  files,
  failure: Schema.optional(Schema.String),
  text: Schema.String,
  createdAt: Schema.Finite,
  readAt: Schema.NullOr(Schema.Finite),
  replyCount: Schema.Finite,
  unreadCount: Schema.optional(Schema.Finite),
  archived: Schema.optional(Schema.Boolean),
})
export type InboxItem = typeof InboxItem.Type

export const InboxPage = Schema.Struct({
  items: Schema.Array(InboxItem),
  hasMore: Schema.Boolean,
  unreadCount: Schema.Finite,
})
export type InboxPage = typeof InboxPage.Type

export const NotificationPreview = Schema.Struct({
  id: Schema.Int,
  kind: Schema.Literals(['chat', 'thread', 'notify']),
  title: Schema.String,
  body: Schema.String,
  url: Schema.String,
})
export type NotificationPreview = typeof NotificationPreview.Type

export const UnreadSummary = Schema.Struct({
  mainUnread: Schema.Finite,
  inboxUnread: Schema.Finite,
  latest: Schema.NullOr(NotificationPreview),
})
export type UnreadSummary = typeof UnreadSummary.Type

export const PushInactiveTimeout = Schema.Literals([60, 120, 300, 600])
export type PushInactiveTimeout = typeof PushInactiveTimeout.Type

export const PresenceState = Schema.Literals(['active', 'idle'])
export type PresenceState = typeof PresenceState.Type

export const PresenceFrame = Schema.Struct({
  type: Schema.Literal('presence'),
  state: PresenceState,
})
export type PresenceFrame = typeof PresenceFrame.Type

export const PushStatus = Schema.Struct({
  publicKey: Schema.String,
  subscriptionCount: Schema.Finite,
  inactiveTimeoutSeconds: PushInactiveTimeout,
})
export type PushStatus = typeof PushStatus.Type

/** A task, or a background command, whose `step` is the last line it said. */
export const RunningTask = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  isJob: Schema.Boolean,
  machine: Schema.String,
  provider: Schema.String,
  model: Schema.String,
  reasoning: Schema.String,
  step: Schema.String,
  tokens: Schema.Int,
  seconds: Schema.Int,
  status: Schema.String,
  ago: Schema.Int,
})

export const chatRequests = {
  'chat.tasks': {
    request: EmptyPayload,
    reply: Schema.Struct({ tasks: Schema.Array(RunningTask) }),
  },
  'chat.job': {
    request: Schema.Struct({ id: Schema.String }),
    reply: Schema.Struct({ command: Schema.String, output: Schema.String }),
  },
  'chat.stopTask': { request: Schema.Struct({ id: Schema.String }), reply: OkReply },
  'chat.search': {
    request: Schema.Struct({
      query: Schema.String,
      before: Schema.optional(Schema.Finite),
      limit: Schema.optional(Schema.Finite),
    }),
    /** Newest first, from the chat and its threads. */
    reply: Schema.Struct({ messages: Schema.Array(ChatMessage), hasMore: Schema.Boolean }),
  },
  'chat.history': {
    request: Schema.Struct({
      before: Schema.optional(Schema.Finite),
      /** Later messages, oldest first, instead of earlier ones. */
      after: Schema.optional(Schema.Finite),
      limit: Schema.optional(Schema.Finite),
    }),
    reply: ChatPage,
  },
  'chat.thread': {
    request: Schema.Struct({
      threadId: Schema.Int,
      before: Schema.optional(Schema.Finite),
      limit: Schema.optional(Schema.Finite),
    }),
    reply: ThreadPage,
  },
  'chat.send': {
    request: Schema.Struct({
      text: Schema.String,
      images,
      /** Ids of files the server has. */
      files: Schema.optional(
        Schema.Array(WebAttachmentId).check(Schema.isMaxLength(maxChatImages)),
      ),
      quoteId: Schema.optional(Schema.Int),
      threadId: Schema.optional(Schema.Int),
    }),
    reply: OkReply,
  },
  'chat.markRead': {
    request: Schema.Struct({
      threadId: Schema.NullOr(Schema.Int),
      upToId: Schema.Int,
      dismiss: Schema.optional(Schema.Boolean),
    }),
    reply: OkReply,
  },
  'chat.unread': {
    request: EmptyPayload,
    reply: UnreadSummary,
  },
  'inbox.followUps': {
    request: Schema.Struct({ id: Schema.Int }),
    reply: Schema.Struct({ messages: Schema.Array(ChatMessage), hasMore: Schema.Boolean }),
  },
  'inbox.list': {
    request: Schema.Struct({
      before: Schema.optional(Schema.Finite),
      limit: Schema.optional(Schema.Finite),
      status: Schema.optional(Schema.Literals(['open', 'done', 'all'])),
      query: Schema.optional(Schema.String),
    }),
    reply: InboxPage,
  },
  'inbox.get': {
    request: Schema.Struct({ id: Schema.Int }),
    reply: Schema.Struct({ item: Schema.NullOr(InboxItem) }),
  },
  'inbox.seen': {
    request: Schema.Struct({ id: Schema.Int }),
    reply: OkReply,
  },
  'inbox.read': {
    request: Schema.Struct({ id: Schema.Int }),
    reply: OkReply,
  },
  'inbox.reopen': {
    request: Schema.Struct({ id: Schema.Int }),
    reply: OkReply,
  },
  'inbox.readAll': {
    request: EmptyPayload,
    reply: OkReply,
  },
  'push.status': {
    request: EmptyPayload,
    reply: PushStatus,
  },
  'push.subscribe': {
    request: Schema.Struct({
      endpoint: Schema.NonEmptyString,
      p256dh: Schema.NonEmptyString,
      auth: Schema.NonEmptyString,
    }),
    reply: OkReply,
  },
  'push.unsubscribe': {
    request: Schema.Struct({
      endpoint: Schema.NonEmptyString,
    }),
    reply: OkReply,
  },
  'push.test': {
    request: EmptyPayload,
    reply: Schema.Struct({ sent: Schema.Finite }),
  },
  'push.setInactiveTimeout': {
    request: Schema.Struct({
      seconds: PushInactiveTimeout,
    }),
    reply: OkReply,
  },
} as const
