import { Schema } from 'effect'
import { EmptyPayload, OkReply } from './shared.ts'

/** How Blob-1 reads a server: Discord, a Slack app, or a sign-in in its own browser or the owner's. */
export const CatchUpVia = Schema.Literals(['discord', 'app', 'browser', 'extension'])
export type CatchUpVia = typeof CatchUpVia.Type

/** Messages of one channel that nobody sent to Blob-1, summarized. */
export const CatchUpItem = Schema.Struct({
  id: Schema.Int,
  source: Schema.String,
  via: CatchUpVia,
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

/** A server or workspace as one connection has it. One that is connected twice is there twice. */
export const CatchUpGroup = Schema.Struct({
  id: Schema.String,
  source: Schema.String,
  via: CatchUpVia,
  server: Schema.String,
  folded: Schema.Boolean,
  unread: Schema.Finite,
  channels: Schema.Array(
    Schema.Struct({
      channelId: Schema.String,
      channel: Schema.String,
      unread: Schema.Finite,
    }),
  ),
})
export type CatchUpGroup = typeof CatchUpGroup.Type

export const CatchUpOverview = Schema.Struct({
  groups: Schema.Array(CatchUpGroup),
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
      /** One channel of one connection, or every channel. */
      source: Schema.NullOr(Schema.String),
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
  /** Whether a group's channels are hidden, in every app. */
  'catchup.fold': {
    request: Schema.Struct({ id: Schema.String, folded: Schema.Boolean }),
    reply: OkReply,
  },
  /** One item, or every one up to `upToId`, of one channel when it is given. */
  'catchup.markRead': {
    request: Schema.Struct({
      id: Schema.optional(Schema.Int),
      upToId: Schema.optional(Schema.Int),
      source: Schema.optional(Schema.String),
      channelId: Schema.optional(Schema.String),
    }),
    reply: OkReply,
  },
} as const
