import { Schema } from 'effect'
import { EmptyPayload, OkReply } from './shared.ts'

/** Messages of one channel that nobody sent to Blob-1, summarized. */
export const CatchUpItem = Schema.Struct({
  id: Schema.Int,
  source: Schema.String,
  serverId: Schema.String,
  server: Schema.String,
  channelId: Schema.String,
  channel: Schema.String,
  url: Schema.String,
  count: Schema.Finite,
  firstDate: Schema.String,
  lastDate: Schema.String,
  /** Empty while it is being written. */
  summary: Schema.String,
  woke: Schema.Boolean,
  /** The notification that told the owner. */
  toldId: Schema.NullOr(Schema.Int),
  read: Schema.Boolean,
})
export type CatchUpItem = typeof CatchUpItem.Type

export const CatchUpOverview = Schema.Struct({
  places: Schema.Array(
    Schema.Struct({
      source: Schema.String,
      serverId: Schema.String,
      server: Schema.String,
      channelId: Schema.String,
      channel: Schema.String,
      unread: Schema.Finite,
    }),
  ),
  unread: Schema.Finite,
  messages: Schema.Finite,
  channels: Schema.Finite,
  woke: Schema.Finite,
  told: Schema.Finite,
  since: Schema.NullOr(Schema.Finite),
})
export type CatchUpOverview = typeof CatchUpOverview.Type

export const CatchUpMessage = Schema.Struct({
  author: Schema.String,
  date: Schema.String,
  text: Schema.String,
  url: Schema.String,
})
export type CatchUpMessage = typeof CatchUpMessage.Type

export const catchUpRequests = {
  'catchup.overview': { request: EmptyPayload, reply: CatchUpOverview },
  'catchup.list': {
    request: Schema.Struct({
      before: Schema.optional(Schema.Int),
      limit: Schema.optional(Schema.Int),
      channelId: Schema.NullOr(Schema.String),
      unread: Schema.optional(Schema.Boolean),
    }),
    reply: Schema.Struct({ items: Schema.Array(CatchUpItem), hasMore: Schema.Boolean }),
  },
  'catchup.messages': {
    request: Schema.Struct({ id: Schema.Int }),
    reply: Schema.Struct({ messages: Schema.Array(CatchUpMessage) }),
  },
  /** One text about everything unread. Empty when there is nothing. */
  'catchup.brief': {
    request: EmptyPayload,
    reply: Schema.Struct({ text: Schema.String, upToId: Schema.Int }),
  },
  /** One item, or every one up to `upToId`, of one channel when it is given. */
  'catchup.markRead': {
    request: Schema.Struct({
      id: Schema.optional(Schema.Int),
      upToId: Schema.optional(Schema.Int),
      channelId: Schema.optional(Schema.String),
    }),
    reply: OkReply,
  },
} as const
