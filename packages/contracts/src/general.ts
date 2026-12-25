import { Schema } from 'effect'
import { EmptyPayload, OkReply } from './shared.ts'

export const Instructions = Schema.Struct({
  text: Schema.String,
  isDefault: Schema.Boolean,
})
export type Instructions = typeof Instructions.Type

export const GeneralPayload = Schema.Struct({
  instructions: Instructions,
  timezone: Schema.String,
  autoRespond: Schema.Boolean,
  codeMode: Schema.Boolean,
  hasUtilityModel: Schema.Boolean,
})
export type GeneralPayload = typeof GeneralPayload.Type

export const generalRequests = {
  'general.get': { request: EmptyPayload, reply: GeneralPayload },
  'general.setInstructions': { request: Schema.Struct({ text: Schema.String }), reply: OkReply },
  'general.resetInstructions': { request: EmptyPayload, reply: OkReply },
  'general.setTimezone': { request: Schema.Struct({ timezone: Schema.String }), reply: OkReply },
  'general.setCodeMode': {
    request: Schema.Struct({ enabled: Schema.Boolean }),
    reply: OkReply,
  },
  'general.setAutoRespond': {
    request: Schema.Struct({ enabled: Schema.Boolean }),
    reply: OkReply,
  },
} as const
