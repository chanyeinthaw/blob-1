import { Schema } from 'effect'
import { OkReply } from './shared.ts'

export const ChatMessage = Schema.Struct({
  id: Schema.Finite,
  bot: Schema.Boolean,
  text: Schema.String,
  createdAt: Schema.Finite,
})
export type ChatMessage = typeof ChatMessage.Type

export const ChatPage = Schema.Struct({
  messages: Schema.Array(ChatMessage),
  hasMore: Schema.Boolean,
  working: Schema.Boolean,
  typingUntil: Schema.NullOr(Schema.Finite),
})
export type ChatPage = typeof ChatPage.Type

export const chatRequests = {
  'chat.history': {
    request: Schema.Struct({
      before: Schema.optional(Schema.Finite),
      limit: Schema.optional(Schema.Finite),
    }),
    reply: ChatPage,
  },
  'chat.send': {
    request: Schema.Struct({ text: Schema.String }),
    reply: OkReply,
  },
} as const
