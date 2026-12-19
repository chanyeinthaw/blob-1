import { Cause, Effect, Schema } from 'effect'
import {
  ExtensionKind,
  FunctionDescriptor,
  HttpResult,
  MessengerOutboundFile,
} from '../protocol/index.ts'

export class ExtensionError extends Schema.TaggedError<
  ExtensionError,
  { readonly brand: unique symbol }
>()('ExtensionError', {
  message: Schema.String,
}) {}

export const extensionError = (message: string) => new ExtensionError({ message })

export const formatCause = <E>(cause: Cause.Cause<E>) =>
  Cause.prettyErrors(cause)[0]?.message ?? Cause.pretty(cause)

export const Welcome = Schema.Struct({
  public_url: Schema.optional(Schema.NullOr(Schema.String)),
  workspace: Schema.optional(Schema.NullOr(Schema.String)),
  extension_id: Schema.NonEmptyString,
  name: Schema.String,
  kind: ExtensionKind,
  http_enabled: Schema.Boolean,
  allowed_secrets: Schema.Array(Schema.String),
})
export type Welcome = typeof Welcome.Type

export const SecretsState = Schema.Struct({
  ready: Schema.Boolean,
  missing: Schema.Array(Schema.String),
  unauthorized: Schema.Array(Schema.String),
})
export type SecretsState = typeof SecretsState.Type

export const HomeMessage = Schema.Struct({
  message_id: Schema.Int,
  text: Schema.String,
  mention: Schema.optional(Schema.Array(Schema.String)),
  files: Schema.optional(Schema.Array(MessengerOutboundFile)),
})
export type HomeMessage = typeof HomeMessage.Type

export const FunctionCaller = Schema.Union([
  Schema.Struct({ type: Schema.Literal('extension'), id: Schema.NonEmptyString }),
  Schema.Struct({ type: Schema.Literal('ui'), id: Schema.Int }),
  Schema.Struct({ type: Schema.Literal('app'), id: Schema.NonEmptyString }),
  Schema.Struct({ type: Schema.Literals(['core', 'agent']) }),
])
export type FunctionCaller = typeof FunctionCaller.Type

export const HttpRequestFrame = Schema.Struct({
  method: Schema.NonEmptyString,
  path: Schema.String,
  query: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
  body_base64: Schema.optional(Schema.String),
})
export type HttpRequestFrame = typeof HttpRequestFrame.Type

export interface HttpIncoming {
  readonly method: string
  readonly path: string
  readonly query: string
  readonly headers: Readonly<Record<string, string>>
  readonly body: Uint8Array
  readonly text: () => string
}

export interface HttpReply {
  readonly status: number
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: string | Uint8Array
}

export const KvEntry = Schema.Struct({
  key: Schema.String,
  value: Schema.String,
  updated_at: Schema.Finite,
})
export type KvEntry = typeof KvEntry.Type

export const KvGetResult = Schema.Struct({ value: Schema.NullOr(Schema.String) })
export const KvDeleteResult = Schema.Struct({ deleted: Schema.Boolean })
export const KvListResult = Schema.Struct({ entries: Schema.Array(KvEntry) })

export const AppKvEntry = Schema.Struct({
  key: Schema.String,
  value: Schema.Json,
  updated_at: Schema.Finite,
})
export type AppKvEntry = typeof AppKvEntry.Type

export const AppKvNamespacesResult = Schema.Struct({ namespaces: Schema.Array(Schema.String) })
export const AppKvListResult = Schema.Struct({ entries: Schema.Array(AppKvEntry) })
export const AppKvGetResult = Schema.Struct({ found: Schema.Boolean, value: Schema.Json })
export const AppKvDeleteResult = Schema.Struct({ deleted: Schema.Boolean })

export const EventEmitResult = Schema.Struct({ event_id: Schema.Int })
export const InboxPushResult = Schema.Struct({ queued: Schema.Boolean })
export const SecretGetResult = Schema.Struct({ name: Schema.String, value: Schema.String })
export const InstructionsResult = Schema.Struct({ text: Schema.String })
export const ConversationResult = Schema.Struct({
  messages: Schema.Array(
    Schema.Struct({
      where: Schema.String,
      author: Schema.NullOr(Schema.String),
      text: Schema.String,
    }),
  ),
})
export const HttpEnableResult = Schema.Struct({ http_enabled: Schema.Boolean })
export const HomeToggleResult = Schema.Struct({ registered: Schema.Boolean })
export const RegisterCountResult = Schema.Struct({ registered: Schema.Int })
export const MessengerToggleResult = Schema.Struct({
  registered: Schema.Boolean,
  messenger: Schema.String,
})
export const MessengerReceiveResult = Schema.Struct({
  queued: Schema.Boolean,
  to: Schema.String,
})

export const DecisionCriterion = Schema.Union([
  Schema.String,
  Schema.Struct({ label: Schema.String, description: Schema.String }),
])
export type DecisionCriterion = typeof DecisionCriterion.Type

export const DecisionRequest = Schema.Struct({
  state: Schema.String,
  instructions: Schema.String,
  criteria: Schema.Array(DecisionCriterion).check(Schema.isMinLength(2)),
})
export type DecisionRequest = typeof DecisionRequest.Type

export const DecisionResult = Schema.Struct({
  choice: Schema.String,
  probability: Schema.NullOr(Schema.Finite),
  source: Schema.Literals(['decision', 'utility']),
})
export type DecisionResult = typeof DecisionResult.Type

export const GenerationResult = Schema.Struct({
  text: Schema.String,
  role: Schema.Literals(['main', 'compaction', 'utility']),
  usage: Schema.optional(
    Schema.Struct({
      input: Schema.Finite,
      cached: Schema.Finite,
      output: Schema.Finite,
    }),
  ),
})
export type GenerationResult = typeof GenerationResult.Type

export const ListedFunction = Schema.Struct({
  extension: Schema.NonEmptyString,
  ...FunctionDescriptor.fields,
})
export type ListedFunction = typeof ListedFunction.Type

export const FunctionListResult = Schema.Struct({
  functions: Schema.Array(ListedFunction),
})
export type FunctionListResult = typeof FunctionListResult.Type

export const ToolCallFrame = Schema.Struct({
  task: Schema.optional(Schema.String),
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  arguments: Schema.optional(Schema.JsonObject),
})

export const FunctionCallFrame = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  arguments: Schema.optional(Schema.JsonObject),
  caller: FunctionCaller,
})

export const CancelFrame = Schema.Struct({
  id: Schema.NonEmptyString,
})

export const ResponseFrame = Schema.Struct({
  id: Schema.NonEmptyString,
  ok: Schema.Boolean,
  result: Schema.optional(Schema.Json),
  error: Schema.optional(Schema.String),
})

const decodeJsonObject = Schema.decodeUnknownEffect(Schema.JsonObject)
export const encodeHttpResult = Schema.encodeEffect(Schema.toCodecJson(HttpResult))

export const toJsonSchema = Effect.fn('ExtensionSdk.toJsonSchema')(function* (schema: Schema.Top) {
  const document = Schema.toJsonSchemaDocument(schema)
  const raw = Object.keys(document.definitions).length
    ? { ...document.schema, $defs: document.definitions }
    : document.schema
  return yield* decodeJsonObject(raw).pipe(
    Effect.mapError(error => extensionError('Invalid JSON Schema: ' + error.message)),
  )
})
