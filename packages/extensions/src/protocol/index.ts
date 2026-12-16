import { ExtensionKind, MiniAppPage } from '@blob-1/contracts'
import { Schema } from 'effect'
export {
  ExtensionKind,
  MiniAppPage,
  type Messenger,
  MessengerPlace,
  MessengerMessage,
  MessengerPerson,
  MessengerChannel,
  MessengerAttachment,
  MessengerInbound,
  MessengerOutboundFile,
  MessengerSend,
  MessengerTyping,
  MessengerRegistration,
  messengerLookups,
} from '@blob-1/contracts'
export const ToolDescriptor = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]+$/)),
  description: Schema.String,
  input_schema: Schema.JsonObject,
  scope: Schema.optional(Schema.Literals(['chat', 'task', 'both'])),
})
export const PromptDescriptor = Schema.Struct({
  text: Schema.NonEmptyString.check(Schema.isMaxLength(8000)),
  scope: Schema.optional(Schema.Literals(['chat', 'task', 'both'])),
})
export const FunctionDescriptor = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]+$/)),
  description: Schema.String,
  kind: Schema.Literals(['query', 'mutation']),
  input_schema: Schema.JsonObject,
  output_schema: Schema.JsonObject,
})

export const HttpResult = Schema.Struct({
  status: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 599 })),
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  body: Schema.optional(Schema.String),
  body_base64: Schema.optional(Schema.String),
})

export const GenerationRequest = Schema.Struct({
  prompt: Schema.NonEmptyString,
  system: Schema.optional(Schema.String),
  role: Schema.optional(Schema.Literals(['main', 'compaction', 'utility'])),
  fallback_main: Schema.optional(Schema.Boolean),
})

export const FunctionInvocation = Schema.Struct({
  extension: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  arguments: Schema.optional(Schema.JsonObject),
  timeout: Schema.optional(
    Schema.Finite.check(Schema.isBetween({ minimum: 0, exclusiveMinimum: true, maximum: 86400 })),
  ),
})
export const ExtensionManifest = Schema.Struct({
  id: Schema.NonEmptyString,
  version: Schema.NonEmptyString,
  protocol: Schema.Literal(1),
  kind: Schema.optional(ExtensionKind),
  name: Schema.optional(Schema.NonEmptyString),
  ui: Schema.optional(MiniAppPage),
})
