import { Schema } from 'effect'

export const Place = Schema.Struct({
  channel: Schema.String,
  thread: Schema.NullOr(Schema.String),
  dm: Schema.Boolean,
})
export type Place = typeof Place.Type

export const Person = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  bot: Schema.Boolean,
})
export type Person = typeof Person.Type

export const Attachment = Schema.Struct({
  name: Schema.String,
  contentType: Schema.NullOr(Schema.String),
  size: Schema.Natural,
  url: Schema.String,
})
export type Attachment = typeof Attachment.Type

export const Quote = Schema.Struct({
  message: Schema.String,
  author: Person,
  text: Schema.String,
  attachments: Schema.Array(Attachment),
})
export type Quote = typeof Quote.Type

export const Missed = Schema.Struct({
  message: Schema.String,
  author: Person,
  date: Schema.String,
  text: Schema.String,
  attachments: Schema.Array(Attachment),
})
export type Missed = typeof Missed.Type

export const Fetched = Schema.Struct({
  message: Schema.String,
  author: Person,
  text: Schema.String,
  date: Schema.String,
  attachments: Schema.Array(Attachment),
})
export type Fetched = typeof Fetched.Type

export const ChannelInfo = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  server: Schema.String,
  guildId: Schema.String,
  thread: Schema.Boolean,
  url: Schema.String,
})
export type ChannelInfo = typeof ChannelInfo.Type

export const PlaceScope = Schema.Struct({
  kind: Schema.Literal('place'),
  place: Place,
})
export type PlaceScope = typeof PlaceScope.Type

export const MessengerScope = Schema.Struct({
  kind: Schema.Literal('messenger'),
})
export type MessengerScope = typeof MessengerScope.Type

export const Scope = Schema.Union([PlaceScope, MessengerScope])
export type Scope = typeof Scope.Type

export const ReplyTarget = Schema.Struct({
  kind: Schema.Literal('reply'),
  place: Place,
  message: Schema.String,
  author: Schema.String,
  first: Schema.Boolean,
  thread: Schema.Boolean,
})
export type ReplyTarget = typeof ReplyTarget.Type

export const ToTarget = Schema.Struct({
  kind: Schema.Literal('to'),
  place: Place,
  createThread: Schema.Boolean,
  fallbackParent: Schema.Boolean,
})
export type ToTarget = typeof ToTarget.Type

export const Target = Schema.Union([ReplyTarget, ToTarget])
export type Target = typeof Target.Type

export const OutboundFile = Schema.Struct({
  name: Schema.String,
  data: Schema.String,
})
export type OutboundFile = typeof OutboundFile.Type

export const Outbound = Schema.Struct({
  target: Target,
  text: Schema.String,
  mention: Schema.Array(Schema.String),
  files: Schema.Array(OutboundFile),
})
export type Outbound = typeof Outbound.Type

export const Sent = Schema.Struct({
  createdThread: Schema.Boolean,
  usedThread: Schema.Boolean,
})
export type Sent = typeof Sent.Type

export const Mark = Schema.Literals(['seen', 'working', 'done', 'failed'])
export type Mark = typeof Mark.Type

export const MarkReaction = Schema.Struct({
  kind: Schema.Literal('mark'),
  mark: Mark,
})
export type MarkReaction = typeof MarkReaction.Type

export const EmojiReaction = Schema.Struct({
  kind: Schema.Literal('emoji'),
  emoji: Schema.String,
})
export type EmojiReaction = typeof EmojiReaction.Type

export const Reaction = Schema.Union([MarkReaction, EmojiReaction])
export type Reaction = typeof Reaction.Type

export const InboundMessageInput = Schema.Struct({
  kind: Schema.Literal('message'),
  messenger: Schema.String,
  place: Place,
  guild: Schema.NullOr(Schema.String),
  message: Schema.String,
  author: Person,
  date: Schema.String,
  text: Schema.String,
  quote: Schema.NullOr(Quote),
  attachments: Schema.Array(Attachment),
  mentions: Schema.Array(Person),
  location: Schema.String,
  earlier: Schema.NullOr(Schema.Natural),
  addressed: Schema.Boolean,
  inline: Schema.optionalKey(Schema.Boolean),
  gapOpen: Schema.optionalKey(Schema.Boolean),
  missed: Schema.Array(Missed),
})
export type InboundMessageInput = typeof InboundMessageInput.Type

export const EventInput = Schema.Struct({
  kind: Schema.Literal('event'),
  source: Schema.String,
  name: Schema.String,
  text: Schema.String,
  for: Schema.optionalKey(Schema.String),
})
export type EventInput = typeof EventInput.Type

export const AgentInput = Schema.Union([InboundMessageInput, EventInput])
export type AgentInput = typeof AgentInput.Type
