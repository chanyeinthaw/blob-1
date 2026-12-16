import {
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FiberMap,
  Logger,
  Predicate,
  PubSub,
  Ref,
  Schedule,
  Schema,
  Stream,
} from 'effect'
import { Base64 } from 'effect/encoding'
import { sessionLoggers } from './logs.ts'
import {
  MessengerSend,
  MessengerTyping,
  messengerLookups,
  type PromptDescriptor,
} from '../protocol/index.ts'
import { Extension, extensionClient, type ExtensionClient, type SessionState } from './client.ts'
import type {
  CompiledFunction,
  CompiledTool,
  HttpHandler,
  MessengerDefinition,
} from './handlers.ts'
import {
  CancelFrame,
  FunctionCallFrame,
  HomeMessage,
  HttpRequestFrame,
  ResponseFrame,
  SecretsState,
  ToolCallFrame,
  Welcome,
  encodeHttpResult,
  extensionError,
  formatCause,
  type ExtensionError,
  type HttpReply,
} from './schema.ts'
import { isThreadEnvironment, openChannel } from './transport.ts'

export interface ExtensionDefinition<R = never> {
  readonly registerTools?: boolean
  readonly tools?: readonly CompiledTool<R>[]
  readonly prompts?: readonly (typeof PromptDescriptor.Type)[]
  readonly functions?: readonly CompiledFunction<R>[]
  readonly secrets?: readonly string[]
  readonly http?: HttpHandler<R>
  readonly httpEnabled?: boolean
  readonly messenger?: MessengerDefinition<R>
  readonly home?: {
    readonly register?: boolean
    readonly onMessage?: (message: HomeMessage) => Effect.Effect<void, ExtensionError, R>
  }
  readonly onSecretsUpdated?: (state: SecretsState) => Effect.Effect<void, ExtensionError, R>
  readonly onTaskEnd?: (id: string) => Effect.Effect<void, ExtensionError, R>
  readonly run?: Effect.Effect<void, ExtensionError, R>
}

const decodeWelcome = Schema.decodeUnknownEffect(Welcome)
const decodeResponse = Schema.decodeUnknownEffect(ResponseFrame)
const decodeToolCall = Schema.decodeUnknownEffect(ToolCallFrame)
const decodeFunctionCall = Schema.decodeUnknownEffect(FunctionCallFrame)
const decodeCancel = Schema.decodeUnknownEffect(CancelFrame)
const decodeHttpRequest = Schema.decodeUnknownEffect(HttpRequestFrame)
const decodeSecretsState = Schema.decodeUnknownEffect(SecretsState)
const decodeHomeMessage = Schema.decodeUnknownEffect(HomeMessage)
const decodeMessengerSend = Schema.decodeUnknownEffect(MessengerSend)
const decodeMessengerTyping = Schema.decodeUnknownEffect(MessengerTyping)
const decodeMessageLookup = Schema.decodeUnknownEffect(messengerLookups.message.request)
const decodeHistoryLookup = Schema.decodeUnknownEffect(messengerLookups.history.request)
const decodeSearchLookup = Schema.decodeUnknownEffect(messengerLookups.search.request)
const decodeParticipantsLookup = Schema.decodeUnknownEffect(messengerLookups.participants.request)
const decodeChannelsLookup = Schema.decodeUnknownEffect(messengerLookups.channels.request)
const utf8 = new TextDecoder()

const reply = Effect.fn('ExtensionSdk.reply')(function* <R>(
  state: SessionState,
  id: string,
  effect: Effect.Effect<Schema.Json, ExtensionError, R>,
) {
  const exit = yield* Effect.exit(effect)
  const frame: Schema.JsonObject = Exit.isSuccess(exit)
    ? { type: 'response', id, ok: true, result: exit.value }
    : { type: 'response', id, ok: false, error: formatCause(exit.cause) }
  yield* state.send(frame).pipe(Effect.ignore)
})

const formatHttpReply = Effect.fn('ExtensionSdk.formatHttpReply')(function* (out: HttpReply) {
  const payload =
    out.body instanceof Uint8Array
      ? { status: out.status, headers: out.headers ?? {}, body_base64: Base64.encode(out.body) }
      : { status: out.status, headers: out.headers ?? {}, body: out.body ?? '' }
  return yield* encodeHttpResult(payload).pipe(Effect.mapError(e => extensionError(e.message)))
})

const handleHttp = Effect.fn('ExtensionSdk.handleHttp')(function* <R>(
  handler: HttpHandler<R> | undefined,
  frame: Schema.JsonObject,
) {
  if (!handler) return yield* extensionError('HTTP handler not configured')
  const req = yield* decodeHttpRequest(frame).pipe(Effect.mapError(e => extensionError(e.message)))
  const body = req.body_base64
    ? yield* Effect.fromResult(Base64.decode(req.body_base64)).pipe(
        Effect.mapError(e => extensionError(e.message)),
      )
    : new Uint8Array()
  const out = yield* handler({
    method: req.method,
    path: req.path,
    query: req.query,
    headers: req.headers,
    body,
    text: () => utf8.decode(body),
  })
  return yield* formatHttpReply(out)
})

const runLookup = <A, B, R>(
  decoder: (input: Schema.Json) => Effect.Effect<A, Schema.SchemaError>,
  handler: ((request: A) => Effect.Effect<B, ExtensionError, R>) | undefined,
  frame: Schema.JsonObject,
  type: string,
) =>
  handler
    ? decoder(frame).pipe(
        Effect.mapError(e => extensionError(e.message)),
        Effect.flatMap(handler),
      )
    : Effect.fail(extensionError('Unsupported messenger method: ' + type))

const handleMessengerLookup = Effect.fn('ExtensionSdk.handleMessengerLookup')(function* <R>(
  def: MessengerDefinition<R>,
  type: string,
  frame: Schema.JsonObject,
) {
  switch (type) {
    case 'messenger.message':
      return yield* runLookup(decodeMessageLookup, def.message, frame, type)
    case 'messenger.history':
      return yield* runLookup(decodeHistoryLookup, def.history, frame, type)
    case 'messenger.search':
      return yield* runLookup(decodeSearchLookup, def.search, frame, type)
    case 'messenger.participants':
      return yield* runLookup(decodeParticipantsLookup, def.participants, frame, type)
    case 'messenger.channels':
      return yield* runLookup(decodeChannelsLookup, def.channels, frame, type)
    default:
      return yield* extensionError('Unsupported messenger method: ' + type)
  }
})

const handleMessenger = Effect.fn('ExtensionSdk.handleMessenger')(function* <R>(
  def: MessengerDefinition<R> | undefined,
  type: string,
  frame: Schema.JsonObject,
) {
  if (!def) return yield* extensionError('Messenger not configured')
  if (type === 'messenger.typing') {
    if (!def.typing) return { ok: true }
    const req = yield* decodeMessengerTyping(frame).pipe(
      Effect.mapError(e => extensionError(e.message)),
    )
    yield* def.typing(req)
    return { ok: true }
  }
  if (type !== 'messenger.send') return yield* handleMessengerLookup(def, type, frame)
  const req = yield* decodeMessengerSend(frame).pipe(
    Effect.mapError(e => extensionError(e.message)),
  )
  yield* def.send(req)
  return { ok: true }
})

const handleResponse = Effect.fn('ExtensionSdk.handleResponse')(function* (
  state: SessionState,
  frame: Schema.JsonObject,
) {
  const res = yield* decodeResponse(frame).pipe(Effect.mapError(e => extensionError(e.message)))
  const waiting = state.pending.get(res.id)
  if (!waiting) return
  yield* Deferred.done(
    waiting,
    res.ok
      ? Exit.succeed(res.result ?? null)
      : Exit.fail(extensionError(res.error ?? 'Core rejected request')),
  )
})

const registerToolsAndFunctions = Effect.fn('ExtensionSdk.registerCatalog')(function* <R>(
  definition: ExtensionDefinition<R>,
) {
  const client = yield* Extension
  if (definition.tools?.length && definition.registerTools !== false) {
    const descriptors = yield* Effect.forEach(definition.tools, t => t.descriptor)
    yield* client.tools.register(descriptors)
  }
  if (definition.prompts?.length) yield* client.prompts.register(definition.prompts)
  if (definition.functions?.length) {
    const descriptors = yield* Effect.forEach(definition.functions, f => f.descriptor)
    yield* client.functions.register(descriptors)
  }
})

const registerCapabilities = Effect.fn('ExtensionSdk.register')(function* <R>(
  definition: ExtensionDefinition<R>,
) {
  const client = yield* Extension
  yield* registerToolsAndFunctions(definition)
  if (definition.secrets?.length) yield* client.secrets.declare(definition.secrets)
  if (definition.httpEnabled !== undefined) yield* client.http.enable(definition.httpEnabled)
  if (definition.messenger) yield* client.messenger.register(definition.messenger.origins)
  const shouldRegisterHome = definition.home?.register ?? definition.home?.onMessage !== undefined
  if (shouldRegisterHome) yield* client.home.register()
})

const handleSecretsUpdate = Effect.fn('ExtensionSdk.handleSecretsUpdate')(function* <R>(
  definition: ExtensionDefinition<R>,
  state: SessionState,
  frame: Schema.JsonObject,
) {
  const next = yield* decodeSecretsState(frame).pipe(
    Effect.mapError(e => extensionError(e.message)),
  )
  yield* Ref.set(state.secretsState, next)
  yield* PubSub.publish(state.secretsUpdates, next)
  if (definition.onSecretsUpdated)
    yield* definition.onSecretsUpdated(next).pipe(Effect.catch(Effect.logError), Effect.forkScoped)
})

const handleHomeNotification = Effect.fn('ExtensionSdk.handleHomeNotification')(function* <R>(
  definition: ExtensionDefinition<R>,
  state: SessionState,
  frame: Schema.JsonObject,
) {
  const message = yield* decodeHomeMessage(frame).pipe(
    Effect.mapError(e => extensionError(e.message)),
  )
  yield* PubSub.publish(state.homeMessages, message)
  if (definition.home?.onMessage)
    yield* definition.home.onMessage(message).pipe(Effect.catch(Effect.logError), Effect.forkScoped)
})

const dispatchToolOrFunction = Effect.fn('ExtensionSdk.dispatchCall')(function* <R>(
  definition: ExtensionDefinition<R>,
  state: SessionState,
  inFlight: FiberMap.FiberMap<string>,
  type: 'tool.call' | 'function.call',
  frame: Schema.JsonObject,
) {
  if (type === 'tool.call') {
    const call = yield* decodeToolCall(frame).pipe(Effect.mapError(e => extensionError(e.message)))
    const match = definition.tools?.find(t => t.name === call.name)
    const run = match
      ? match.invoke(call.arguments ?? {}, call.task)
      : Effect.fail(extensionError('Unknown tool: ' + call.name))
    yield* FiberMap.run(inFlight, call.id, reply(state, call.id, run))
    return
  }
  const call = yield* decodeFunctionCall(frame).pipe(
    Effect.mapError(e => extensionError(e.message)),
  )
  const match = definition.functions?.find(f => f.name === call.name)
  const run = match
    ? match.invoke(call.arguments ?? {}, call.caller)
    : Effect.fail(extensionError('Unknown function: ' + call.name))
  yield* FiberMap.run(inFlight, call.id, reply(state, call.id, run))
})

const dispatchRequest = Effect.fn('ExtensionSdk.dispatchRequest')(function* <R>(
  definition: ExtensionDefinition<R>,
  state: SessionState,
  inFlight: FiberMap.FiberMap<string>,
  type: string,
  frame: Schema.JsonObject,
) {
  if (type === 'tool.call' || type === 'function.call')
    return yield* dispatchToolOrFunction(definition, state, inFlight, type, frame)
  const id = Predicate.isString(frame.id) ? frame.id : ''
  if (!id) return
  if (type === 'http.request')
    return yield* FiberMap.run(inFlight, id, reply(state, id, handleHttp(definition.http, frame)))
  if (type.startsWith('messenger.'))
    yield* FiberMap.run(
      inFlight,
      id,
      reply(state, id, handleMessenger(definition.messenger, type, frame)),
    )
})

const dispatchFrame = Effect.fn('ExtensionSdk.dispatch')(function* <R>(
  definition: ExtensionDefinition<R>,
  state: SessionState,
  inFlight: FiberMap.FiberMap<string>,
  frame: Schema.JsonObject,
) {
  const type = Predicate.isString(frame.type) ? frame.type : ''
  if (type === 'task.end' && definition.onTaskEnd && Predicate.isString(frame.task))
    return yield* definition
      .onTaskEnd(frame.task)
      .pipe(Effect.catch(Effect.logError), Effect.forkScoped, Effect.asVoid)
  if (type === 'response') return yield* handleResponse(state, frame)
  if (type === 'secrets.updated') return yield* handleSecretsUpdate(definition, state, frame)
  if (type === 'home.message') return yield* handleHomeNotification(definition, state, frame)
  if (type === 'tool.cancel' || type === 'function.cancel') {
    const { id } = yield* decodeCancel(frame).pipe(Effect.mapError(e => extensionError(e.message)))
    return yield* FiberMap.remove(inFlight, id)
  }
  return yield* dispatchRequest(definition, state, inFlight, type, frame)
})

const runSession = Effect.fn('ExtensionSdk.session')(function* <R>(
  definition: ExtensionDefinition<R>,
) {
  const channel = yield* openChannel()
  const loggers = yield* sessionLoggers(channel)
  const pending = new Map<string, Deferred.Deferred<Schema.Json, ExtensionError>>()
  const inFlight = yield* FiberMap.make<string>()
  const secretsState = yield* Ref.make<SecretsState>({
    ready: true,
    missing: [],
    unauthorized: [],
  })
  const secretsUpdates = yield* PubSub.sliding<SecretsState>(32)
  const homeMessages = yield* PubSub.sliding<HomeMessage>(64)
  const welcomed = yield* Deferred.make<ExtensionClient, ExtensionError>()
  let active: { state: SessionState; client: ExtensionClient } | undefined
  yield* Effect.addFinalizer(() =>
    Effect.forEach(
      pending.values(),
      waiting => Deferred.fail(waiting, extensionError('Extension disconnected')),
      { discard: true },
    ).pipe(Effect.andThen(channel.close)),
  )
  const reader = yield* channel.frames.pipe(
    Stream.runForEach(frame =>
      Effect.gen(function* () {
        if (!active) {
          if (frame.type !== 'welcome') return
          const welcome = yield* decodeWelcome(frame).pipe(
            Effect.mapError(e => extensionError(e.message)),
          )
          const state: SessionState = {
            welcome,
            send: channel.send,
            pending,
            secretsState,
            secretsUpdates,
            homeMessages,
          }
          const client = extensionClient(state)
          active = { state, client }
          yield* Deferred.succeed(welcomed, client)
          return
        }
        yield* dispatchFrame(definition, active.state, inFlight, frame).pipe(
          Effect.provideService(Extension, active.client),
        )
      }),
    ),
    Effect.onExit(exit =>
      Deferred.fail(
        welcomed,
        Exit.isFailure(exit)
          ? extensionError(formatCause(exit.cause))
          : extensionError('Channel closed before welcome'),
      ).pipe(Effect.ignore),
    ),
    Effect.provideService(Logger.CurrentLoggers, loggers),
    Effect.forkScoped,
  )
  const client = yield* Deferred.await(welcomed)
  yield* registerCapabilities(definition).pipe(
    Effect.provideService(Extension, client),
    Effect.provideService(Logger.CurrentLoggers, loggers),
  )
  if (definition.run)
    yield* definition.run.pipe(
      Effect.provideService(Extension, client),
      Effect.catch(Effect.logError),
      Effect.provideService(Logger.CurrentLoggers, loggers),
      Effect.forkScoped,
    )
  yield* Fiber.join(reader)
}, Effect.scoped)

export const serve = Effect.fn('ExtensionSdk.serve')(function* <R>(
  definition: ExtensionDefinition<R>,
) {
  if (isThreadEnvironment()) return yield* runSession(definition)
  const backoff = Schedule.exponential('1 second').pipe(
    Schedule.modifyDelay(({ duration }) =>
      Effect.succeed(Duration.min(duration, Duration.seconds(30))),
    ),
  )
  yield* runSession(definition).pipe(
    Effect.catch(error => Effect.logWarning('Extension session ended: ' + error.message)),
    Effect.repeat(backoff),
  )
})
