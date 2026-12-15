import { Effect, Schema } from 'effect'
import {
  MessengerSend,
  MessengerTyping,
  messengerLookups,
  type FunctionDescriptor,
  type ToolDescriptor,
} from '../protocol/index.ts'
import {
  extensionError,
  toJsonSchema,
  type ExtensionError,
  type FunctionCaller,
  type HttpIncoming,
  type HttpReply,
} from './schema.ts'

export interface CompiledTool<R = never> {
  readonly descriptor: Effect.Effect<typeof ToolDescriptor.Type, ExtensionError>
  readonly name: string
  readonly invoke: (
    args: Schema.JsonObject,
    task?: string,
  ) => Effect.Effect<Schema.Json, ExtensionError, R>
}

export interface CompiledFunction<R = never> {
  readonly descriptor: Effect.Effect<typeof FunctionDescriptor.Type, ExtensionError>
  readonly name: string
  readonly invoke: (
    args: Schema.JsonObject,
    caller: FunctionCaller,
  ) => Effect.Effect<Schema.Json, ExtensionError, R>
}

export type HttpHandler<R = never> = (
  request: HttpIncoming,
) => Effect.Effect<HttpReply, ExtensionError, R>

export interface MessengerDefinition<R = never> {
  readonly origins?: readonly string[]
  readonly send: (request: typeof MessengerSend.Type) => Effect.Effect<void, ExtensionError, R>
  readonly typing?: (request: typeof MessengerTyping.Type) => Effect.Effect<void, ExtensionError, R>
  readonly message?: (
    request: (typeof messengerLookups)['message']['request']['Type'],
  ) => Effect.Effect<(typeof messengerLookups)['message']['reply']['Type'], ExtensionError, R>
  readonly history?: (
    request: (typeof messengerLookups)['history']['request']['Type'],
  ) => Effect.Effect<(typeof messengerLookups)['history']['reply']['Type'], ExtensionError, R>
  readonly search?: (
    request: (typeof messengerLookups)['search']['request']['Type'],
  ) => Effect.Effect<(typeof messengerLookups)['search']['reply']['Type'], ExtensionError, R>
  readonly participants?: (
    request: (typeof messengerLookups)['participants']['request']['Type'],
  ) => Effect.Effect<(typeof messengerLookups)['participants']['reply']['Type'], ExtensionError, R>
  readonly channels?: (
    request: (typeof messengerLookups)['channels']['request']['Type'],
  ) => Effect.Effect<(typeof messengerLookups)['channels']['reply']['Type'], ExtensionError, R>
}

export function tool<S extends Schema.Top & { readonly DecodingServices: never }, E, R>(spec: {
  readonly name: string
  readonly description: string
  readonly input: S
  readonly scope?: 'chat' | 'task' | 'both'
  readonly handler: (args: S['Type'], task: string | undefined) => Effect.Effect<Schema.Json, E, R>
}) {
  const decode = Schema.decodeUnknownEffect(spec.input)
  const descriptor = toJsonSchema(spec.input).pipe(
    Effect.map(input_schema =>
      spec.scope === undefined
        ? { name: spec.name, description: spec.description, input_schema }
        : { name: spec.name, description: spec.description, input_schema, scope: spec.scope },
    ),
  )
  const invoke = Effect.fn('Extension.tool:' + spec.name)(function* (
    args: Schema.JsonObject,
    task?: string,
  ) {
    const parsed = yield* decode(args).pipe(Effect.mapError(e => extensionError(e.message)))
    return yield* spec
      .handler(parsed, task)
      .pipe(Effect.mapError(e => extensionError(e instanceof Error ? e.message : String(e))))
  })
  return { name: spec.name, descriptor, invoke } satisfies CompiledTool<R>
}

export function fn<
  I extends Schema.Top & { readonly DecodingServices: never },
  O extends Schema.Top & { readonly EncodingServices: never },
  E,
  R,
>(spec: {
  readonly name: string
  readonly description: string
  readonly kind: 'query' | 'mutation'
  readonly input: I
  readonly output: O
  readonly handler: (args: I['Type'], caller: FunctionCaller) => Effect.Effect<O['Type'], E, R>
}) {
  const decodeInput = Schema.decodeUnknownEffect(spec.input)
  const encodeOutput = Schema.encodeEffect(Schema.toCodecJson(spec.output))
  const descriptor = Effect.gen(function* () {
    return {
      name: spec.name,
      description: spec.description,
      kind: spec.kind,
      input_schema: yield* toJsonSchema(spec.input),
      output_schema: yield* toJsonSchema(spec.output),
    }
  })
  const invoke = Effect.fn('Extension.fn:' + spec.name)(function* (
    args: Schema.JsonObject,
    caller: FunctionCaller,
  ) {
    const parsed = yield* decodeInput(args).pipe(Effect.mapError(e => extensionError(e.message)))
    const result = yield* spec
      .handler(parsed, caller)
      .pipe(Effect.mapError(e => extensionError(e instanceof Error ? e.message : String(e))))
    return yield* encodeOutput(result).pipe(Effect.mapError(e => extensionError(e.message)))
  })
  return { name: spec.name, descriptor, invoke } satisfies CompiledFunction<R>
}

export function http<E, R>(handler: (request: HttpIncoming) => Effect.Effect<HttpReply, E, R>) {
  return Effect.fn('Extension.http')(function* (request: HttpIncoming) {
    return yield* handler(request).pipe(
      Effect.mapError(e => extensionError(e instanceof Error ? e.message : String(e))),
    )
  }) satisfies HttpHandler<R>
}

export function messenger<R = never>(definition: MessengerDefinition<R>) {
  return definition
}
