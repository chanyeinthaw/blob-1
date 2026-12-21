import { Schema } from 'effect'
export const MessengerPerson = Schema.Struct({
  name: Schema.String,
  id: Schema.String,
  bot: Schema.optionalKey(Schema.Boolean),
})
export const MessengerAttachment = Schema.Struct({
  name: Schema.String,
  content_type: Schema.optionalKey(Schema.NullOr(Schema.String)),
  size: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  url: Schema.String,
})
export const MessengerQuote = Schema.Struct({
  author: MessengerPerson,
  message: Schema.String,
  text: Schema.String,
  attachments: Schema.optionalKey(Schema.Array(MessengerAttachment)),
})
export const MessengerMessage = Schema.Struct({
  ...MessengerQuote.fields,
  date: Schema.String,
  replyTo: Schema.optionalKey(Schema.String),
  quote: Schema.optionalKey(MessengerQuote),
})
export const messageFields = {
  author: MessengerPerson,
  where: Schema.String,
  earlier: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  inline: Schema.optionalKey(Schema.Boolean),
  unaddressed: Schema.optionalKey(Schema.Boolean),
  quote: Schema.optionalKey(Schema.NullOr(MessengerQuote)),
  attachments: Schema.optionalKey(Schema.Array(MessengerAttachment)),
  ordered: Schema.optionalKey(Schema.Boolean),
  missed: Schema.optionalKey(Schema.Array(MessengerMessage)),
}

export const MessengerPlace = Schema.Struct({
  channel: Schema.NonEmptyString,
  thread: Schema.optionalKey(Schema.NullOr(Schema.NonEmptyString)),
  dm: Schema.Boolean,
})
export const MessengerInbound = Schema.Struct({
  ...messageFields,
  place: MessengerPlace,
  message: Schema.NonEmptyString,
  text: Schema.String,
})
export const MessengerChannel = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.String,
  server: Schema.String,
  guild_id: Schema.String,
  thread: Schema.Boolean,
  url: Schema.String,
  place: Schema.optionalKey(MessengerPlace),
})
export const MessengerRegistration = Schema.Struct({
  origins: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
})
export const MessengerOutboundFile = Schema.Struct({
  name: Schema.NonEmptyString,
  data_base64: Schema.String,
})
export const MessengerSend = Schema.Struct({
  place: MessengerPlace,
  text: Schema.String,
  reply: Schema.NullOr(Schema.String),
  inline: Schema.Boolean,
  mention: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  thread: Schema.optionalKey(Schema.Boolean),
  first: Schema.optionalKey(Schema.Boolean),
  author: Schema.optionalKey(Schema.String),
  files: Schema.optionalKey(Schema.Array(MessengerOutboundFile)),
})
export const MessengerTyping = Schema.Struct({
  place: MessengerPlace,
})
const filter = Schema.optionalKey(Schema.String)
const conversation = Schema.Union([MessengerPlace, Schema.NonEmptyString])
const scope = Schema.NullOr(conversation)
const limit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))
const messages = Schema.Array(MessengerMessage)
export const messengerLookups = {
  message: {
    request: Schema.Union([
      Schema.Struct({ link: Schema.NonEmptyString }),
      Schema.Struct({ place: conversation, message: Schema.NonEmptyString }),
    ]),
    reply: MessengerMessage,
  },
  history: {
    request: Schema.Struct({ place: conversation, before: filter, limit }),
    reply: messages,
  },
  search: {
    request: Schema.Struct({ place: scope, query: Schema.NonEmptyString, limit }),
    reply: messages,
  },
  participants: {
    request: Schema.Struct({ place: scope, query: filter }),
    reply: Schema.Array(MessengerPerson),
  },
  channels: {
    request: Schema.Struct({ server: filter, query: filter }),
    reply: Schema.Array(MessengerChannel),
  },
} as const
export type LookupMethod = keyof typeof messengerLookups
export type Messenger = {
  send: (request: typeof MessengerSend.Type) => Promise<void>
  typing?: (request: typeof MessengerTyping.Type) => Promise<void>
} & {
  [K in LookupMethod]: (
    request: (typeof messengerLookups)[K]['request']['Type'],
  ) => Promise<(typeof messengerLookups)[K]['reply']['Type']>
}
