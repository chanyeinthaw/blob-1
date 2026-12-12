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
} as const
