import { Context, Deferred, Duration, Effect, PubSub, Ref, Schema, Stream } from 'effect'
import {
  type FunctionDescriptor,
  type GenerationRequest,
  type MessengerInbound,
  MessengerPlace,
  type PromptDescriptor,
  type ToolDescriptor,
} from '../protocol/index.ts'
import {
  AppKvDeleteResult,
  AppKvGetResult,
  AppKvListResult,
  AppKvNamespacesResult,
  DecisionResult,
  EventEmitResult,
  FunctionListResult,
  GenerationResult,
  HomeToggleResult,
  HttpEnableResult,
  InboxPushResult,
  KvDeleteResult,
  KvGetResult,
  KvListResult,
  MessengerReceiveResult,
  MessengerToggleResult,
  RegisterCountResult,
  SecretGetResult,
  InstructionsResult,
  ConversationResult,
  SecretsState,
  extensionError,
  type DecisionRequest,
  type ExtensionError,
  type HomeMessage,
  type Welcome,
} from './schema.ts'

const decodeTarget = Schema.decodeUnknownEffect(
  Schema.Struct({ place: MessengerPlace, message: Schema.NullOr(Schema.String) }),
)
const decodeKvGet = Schema.decodeUnknownEffect(KvGetResult)
const decodeKvDelete = Schema.decodeUnknownEffect(KvDeleteResult)
const decodeKvList = Schema.decodeUnknownEffect(KvListResult)
const decodeAppKvNamespaces = Schema.decodeUnknownEffect(AppKvNamespacesResult)
const decodeAppKvList = Schema.decodeUnknownEffect(AppKvListResult)
const decodeAppKvGet = Schema.decodeUnknownEffect(AppKvGetResult)
const decodeAppKvDelete = Schema.decodeUnknownEffect(AppKvDeleteResult)
const decodeSecretsState = Schema.decodeUnknownEffect(SecretsState)
const decodeSecretGet = Schema.decodeUnknownEffect(SecretGetResult)
const decodeInstructions = Schema.decodeUnknownEffect(InstructionsResult)
const decodeConversation = Schema.decodeUnknownEffect(ConversationResult)
const decodeEventEmit = Schema.decodeUnknownEffect(EventEmitResult)
const decodeInboxPush = Schema.decodeUnknownEffect(InboxPushResult)
const decodeHttpEnable = Schema.decodeUnknownEffect(HttpEnableResult)
const decodeHomeToggle = Schema.decodeUnknownEffect(HomeToggleResult)
const decodeRegisterCount = Schema.decodeUnknownEffect(RegisterCountResult)
const decodeMessengerToggle = Schema.decodeUnknownEffect(MessengerToggleResult)
const decodeMessengerReceive = Schema.decodeUnknownEffect(MessengerReceiveResult)
const decodeDecision = Schema.decodeUnknownEffect(DecisionResult)
const decodeGeneration = Schema.decodeUnknownEffect(GenerationResult)
const decodeFunctionList = Schema.decodeUnknownEffect(FunctionListResult)

const compactObject = (entries: readonly (readonly [string, Schema.Json | undefined])[]) =>
  Object.fromEntries(
    entries.filter((entry): entry is [string, Schema.Json] => entry[1] !== undefined),
  )

const encodeTool = (t: typeof ToolDescriptor.Type) =>
  compactObject([
    ['name', t.name],
    ['description', t.description],
    ['input_schema', t.input_schema],
    ['scope', t.scope],
  ])

const encodeGeneration = (input: typeof GenerationRequest.Type) =>
  compactObject([
    ['prompt', input.prompt],
    ['system', input.system],
    ['role', input.role],
    ['fallback_main', input.fallback_main],
  ])

export interface EmitEventInput {
  readonly text: string
  readonly name?: string
  readonly for?: string
}

export interface InboxPushInput {
  readonly text: string
  readonly message?: string
  readonly channel?: string
  readonly channelName?: string
  readonly author?: string
  readonly bot?: boolean
}

export interface SessionState {
  readonly welcome: Welcome
  readonly send: (frame: Schema.JsonObject) => Effect.Effect<void, ExtensionError>
  readonly pending: Map<string, Deferred.Deferred<Schema.Json, ExtensionError>>
  readonly secretsState: Ref.Ref<SecretsState>
  readonly secretsUpdates: PubSub.PubSub<SecretsState>
  readonly homeMessages: PubSub.PubSub<HomeMessage>
}

const decodeWith =
  <A>(decoder: (input: Schema.Json) => Effect.Effect<A, Schema.SchemaError>) =>
  (effect: Effect.Effect<Schema.Json, ExtensionError>) =>
    effect.pipe(
      Effect.flatMap(value => decoder(value).pipe(Effect.mapError(e => extensionError(e.message)))),
    )

export const extensionClient = (state: SessionState) => {
  let sequence = 0
  const request = Effect.fn('Extension.request')(function* (
    type: string,
    payload: Schema.JsonObject = {},
    timeout: Duration.Input = '30 seconds',
  ) {
    const id = 'sdk_' + ++sequence
    const waiting = yield* Deferred.make<Schema.Json, ExtensionError>()
    state.pending.set(id, waiting)
    return yield* state.send({ ...payload, type, id }).pipe(
      Effect.andThen(Deferred.await(waiting)),
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () => Effect.fail(extensionError('Request timed out: ' + type)),
      }),
      Effect.ensuring(Effect.sync(() => state.pending.delete(id))),
    )
  })

  return {
    welcome: state.welcome,
    request,
    tools: {
      register: (tools: readonly (typeof ToolDescriptor.Type)[]) =>
        request('tools.register', { tools: tools.map(encodeTool) }).pipe(
          decodeWith(decodeRegisterCount),
        ),
    },
    prompts: {
      register: (prompts: readonly (typeof PromptDescriptor.Type)[]) =>
        request('prompts.register', {
          prompts: prompts.map(p =>
            compactObject([
              ['text', p.text],
              ['scope', p.scope],
            ]),
          ),
        }).pipe(decodeWith(decodeRegisterCount)),
    },
    functions: {
      register: (functions: readonly (typeof FunctionDescriptor.Type)[]) =>
        request('functions.register', { functions: [...functions] }).pipe(
          decodeWith(decodeRegisterCount),
        ),
      list: (extension?: string) =>
        request('functions.list', extension === undefined ? {} : { extension }).pipe(
          decodeWith(decodeFunctionList),
        ),
      call: (extension: string, name: string, args: Schema.JsonObject = {}, timeout = 300) =>
        request(
          'functions.call',
          { extension, name, arguments: args, timeout },
          Duration.seconds(timeout + 5),
        ),
    },
    kv: {
      get: (key: string) =>
        request('kv.get', { key }).pipe(
          decodeWith(decodeKvGet),
          Effect.map(r => r.value),
        ),
      set: (key: string, value: Schema.Json) =>
        request('kv.set', { key, value }).pipe(Effect.asVoid),
      delete: (key: string) =>
        request('kv.delete', { key }).pipe(
          decodeWith(decodeKvDelete),
          Effect.map(r => r.deleted),
        ),
      list: (prefix?: string) =>
        request('kv.list', prefix === undefined ? {} : { prefix }).pipe(
          decodeWith(decodeKvList),
          Effect.map(r => r.entries),
        ),
    },
    appKv: {
      namespaces: () =>
        request('app.kv.namespaces').pipe(
          decodeWith(decodeAppKvNamespaces),
          Effect.map(r => r.namespaces),
        ),
      list: (namespace: string, prefix?: string) =>
        request('app.kv.list', prefix === undefined ? { namespace } : { namespace, prefix }).pipe(
          decodeWith(decodeAppKvList),
          Effect.map(r => r.entries),
        ),
      get: (namespace: string, key: string) =>
        request('app.kv.get', { namespace, key }).pipe(decodeWith(decodeAppKvGet)),
      set: (namespace: string, key: string, value: Schema.Json) =>
        request('app.kv.set', { namespace, key, value }).pipe(Effect.asVoid),
      delete: (namespace: string, key: string) =>
        request('app.kv.delete', { namespace, key }).pipe(
          decodeWith(decodeAppKvDelete),
          Effect.map(r => r.deleted),
        ),
    },
    instructions: request('instructions.get', {}).pipe(
      decodeWith(decodeInstructions),
      Effect.map(r => r.text),
    ),
    conversation: request('chat.recent', {}).pipe(
      decodeWith(decodeConversation),
      Effect.map(r => r.messages),
    ),
    secrets: {
      declare: (secrets: readonly string[]) =>
        request('secrets.declare', { secrets: [...secrets] }).pipe(
          decodeWith(decodeSecretsState),
          Effect.tap(next => Ref.set(state.secretsState, next)),
        ),
      get: (name: string) =>
        request('secrets.get', { name }).pipe(
          decodeWith(decodeSecretGet),
          Effect.map(r => r.value),
        ),
      state: Ref.get(state.secretsState),
      updates: Stream.fromPubSub(state.secretsUpdates),
    },
    events: {
      emit: (input: EmitEventInput) =>
        request(
          'event.emit',
          compactObject([
            ['text', input.text],
            ['name', input.name],
            ['for', input.for],
          ]),
        ).pipe(decodeWith(decodeEventEmit)),
    },
    inbox: {
      push: (input: InboxPushInput) =>
        request(
          'inbox.push',
          compactObject([
            ['text', input.text],
            ['message', input.message],
            ['channel', input.channel],
            ['channel_name', input.channelName],
            ['author', input.author],
            ['bot', input.bot],
          ]),
        ).pipe(decodeWith(decodeInboxPush)),
    },
    http: {
      enable: (enabled: boolean) =>
        request('http.enable', { enabled }).pipe(
          decodeWith(decodeHttpEnable),
          Effect.map(r => r.http_enabled),
        ),
    },
    home: {
      register: () =>
        request('home.register').pipe(
          decodeWith(decodeHomeToggle),
          Effect.map(r => r.registered),
        ),
      unregister: () =>
        request('home.unregister').pipe(
          decodeWith(decodeHomeToggle),
          Effect.map(r => r.registered),
        ),
      messages: Stream.fromPubSub(state.homeMessages),
    },
    messenger: {
      register: (origins?: readonly string[]) =>
        request('messenger.register', origins === undefined ? {} : { origins: [...origins] }).pipe(
          decodeWith(decodeMessengerToggle),
        ),
      unregister: () => request('messenger.unregister').pipe(decodeWith(decodeMessengerToggle)),
      resolve: (token: string) =>
        request('messenger.resolve', token.startsWith('m') ? { reply: token } : { to: token }).pipe(
          decodeWith(decodeTarget),
        ),
      receive: (message: typeof MessengerInbound.Type) =>
        request('messenger.receive', message).pipe(decodeWith(decodeMessengerReceive)),
    },
    llm: {
      decide: (input: DecisionRequest) =>
        request('llm.decide', input, '120 seconds').pipe(decodeWith(decodeDecision)),
      generate: (input: typeof GenerationRequest.Type) =>
        request('llm.generate', encodeGeneration(input), '120 seconds').pipe(
          decodeWith(decodeGeneration),
        ),
    },
  }
}

export type ExtensionClient = ReturnType<typeof extensionClient>

export class Extension extends Context.Service<Extension, ExtensionClient>()(
  '@blob-1/extensions/sdk/client/Extension',
) {}
