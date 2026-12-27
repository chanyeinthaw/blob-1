import { Schema } from 'effect'
import { EmptyPayload, OkReply } from './shared.ts'

export const SecretItem = Schema.Struct({
  name: Schema.String,
  createdAt: Schema.Finite,
  updatedAt: Schema.Finite,
})
export type SecretItem = typeof SecretItem.Type

export const SecretsPayload = Schema.Struct({
  publicUrl: Schema.NullOr(Schema.String),
  secrets: Schema.Array(SecretItem),
})
export type SecretsPayload = typeof SecretsPayload.Type

export const SecretRequestLink = Schema.Struct({
  url: Schema.String,
  expiresAt: Schema.Finite,
})
export type SecretRequestLink = typeof SecretRequestLink.Type

/** Values the agent asked the owner for, answered together. */
export const SecretAsk = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  reason: Schema.String,
  url: Schema.String,
  fields: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      label: Schema.String,
      placeholder: Schema.String,
      hidden: Schema.Boolean,
      optional: Schema.Boolean,
    }),
  ),
  createdAt: Schema.Finite,
})
export type SecretAsk = typeof SecretAsk.Type

/** A secret the agent handed to the owner, which can be shown once. */
export const SecretShare = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  expiresAt: Schema.Finite,
})
export type SecretShare = typeof SecretShare.Type

export const SecretCards = Schema.Struct({
  asks: Schema.Array(SecretAsk),
  shares: Schema.Array(SecretShare),
})

/** A one-time link that nobody has used yet. */
export const SecretOpenLink = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(['share', 'request']),
  title: Schema.String,
  sentTo: Schema.String,
  expiresAt: Schema.Finite,
})
export type SecretOpenLink = typeof SecretOpenLink.Type

const ById = Schema.Struct({ id: Schema.String })

export const secretRequests = {
  'secrets.list': { request: EmptyPayload, reply: SecretsPayload },
  'secrets.set': {
    request: Schema.Struct({ name: Schema.String, value: Schema.String }),
    reply: OkReply,
  },
  'secrets.remove': { request: Schema.Struct({ name: Schema.String }), reply: OkReply },
  'secrets.requestLink': {
    request: Schema.Struct({ name: Schema.String, label: Schema.optional(Schema.String) }),
    reply: SecretRequestLink,
  },
  'secrets.cards': { request: EmptyPayload, reply: SecretCards },
  'secrets.answer': {
    request: Schema.Struct({
      id: Schema.String,
      values: Schema.Record(Schema.String, Schema.String),
    }),
    reply: OkReply,
  },
  'secrets.dismiss': { request: ById, reply: OkReply },
  'secrets.show': { request: ById, reply: Schema.Struct({ value: Schema.String }) },
  'secrets.links': {
    request: EmptyPayload,
    reply: Schema.Struct({ links: Schema.Array(SecretOpenLink) }),
  },
  'secrets.cancelLink': { request: ById, reply: OkReply },
} as const
