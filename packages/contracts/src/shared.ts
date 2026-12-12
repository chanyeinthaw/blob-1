import { Schema } from 'effect'

export const OkReply = Schema.Struct({ ok: Schema.Boolean })
export type OkReply = typeof OkReply.Type

export const EmptyPayload = Schema.Struct({})
