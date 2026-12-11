import { Context, Effect, Layer } from 'effect'

import type { AgentEnv } from '../api.ts'
import { PluginClient } from '../internal.ts'
import { IpcError, toIpcError } from '../ipc.ts'
import type {
  MessengerChannelsReply,
  MessengerChannelsRequest,
  MessengerDirectReply,
  MessengerDirectRequest,
  MessengerHistoryReply,
  MessengerHistoryRequest,
  MessengerMessageReply,
  MessengerMessageRequest,
  MessengerParticipantsReply,
  MessengerParticipantsRequest,
  MessengerReactRequest,
  MessengerRenameThreadRequest,
  MessengerResolveReply,
  MessengerResolveRequest,
  MessengerResolveThreadReply,
  MessengerResolveThreadRequest,
  MessengerSearchReply,
  MessengerSearchRequest,
  MessengerSendReply,
  MessengerSendRequest,
  MessengerTypingRequest,
} from '../protocol/index.ts'

export type MessengerSendInput = MessengerSendRequest
export type MessengerReactInput = MessengerReactRequest
export type MessengerRenameThreadInput = MessengerRenameThreadRequest
export type MessengerMessageInput = MessengerMessageRequest
export type MessengerHistoryInput = MessengerHistoryRequest
export type MessengerSearchInput = MessengerSearchRequest
export type MessengerParticipantsInput = MessengerParticipantsRequest
export type MessengerChannelsInput = MessengerChannelsRequest
export type MessengerTypingInput = MessengerTypingRequest
export type MessengerDirectInput = MessengerDirectRequest
export type MessengerResolveInput = MessengerResolveRequest
export type MessengerResolveThreadInput = MessengerResolveThreadRequest

export interface MessengerImplementation {
  readonly send: (input: MessengerSendInput) => Effect.Effect<MessengerSendReply, Error, AgentEnv>
  readonly react: (input: MessengerReactInput) => Effect.Effect<null, Error, AgentEnv>
  readonly renameThread: (input: MessengerRenameThreadInput) => Effect.Effect<null, Error, AgentEnv>
  readonly message: (
    input: MessengerMessageInput,
  ) => Effect.Effect<MessengerMessageReply, Error, AgentEnv>
  readonly history: (
    input: MessengerHistoryInput,
  ) => Effect.Effect<MessengerHistoryReply, Error, AgentEnv>
  readonly search: (
    input: MessengerSearchInput,
  ) => Effect.Effect<MessengerSearchReply, Error, AgentEnv>
  readonly participants: (
    input: MessengerParticipantsInput,
  ) => Effect.Effect<MessengerParticipantsReply, Error, AgentEnv>
  readonly channels: (
    input: MessengerChannelsInput,
  ) => Effect.Effect<MessengerChannelsReply, Error, AgentEnv>
  readonly typing: (input: MessengerTypingInput) => Effect.Effect<null, Error, AgentEnv>
  readonly direct: (
    input: MessengerDirectInput,
  ) => Effect.Effect<MessengerDirectReply, Error, AgentEnv>
  readonly resolve: (
    input: MessengerResolveInput,
  ) => Effect.Effect<MessengerResolveReply, Error, AgentEnv>
  readonly resolveThread?: (
    input: MessengerResolveThreadInput,
  ) => Effect.Effect<MessengerResolveThreadReply, Error, AgentEnv>
}

export interface MessengerService {
  readonly register: (
    name: string,
    implementation: MessengerImplementation,
  ) => Effect.Effect<void, IpcError>
}

export class Messenger extends Context.Service<Messenger, MessengerService>()(
  '@blob-1/plugin-callbacks/agent/services/messenger',
) {
  static readonly register = (name: string, implementation: MessengerImplementation) =>
    Effect.flatMap(Messenger, service => service.register(name, implementation))
}

export interface MessengerRegistryService {
  readonly set: (implementation: MessengerImplementation) => void
  readonly clear: () => void
  readonly current: Effect.Effect<MessengerImplementation, Error>
}

export class MessengerRegistry extends Context.Service<
  MessengerRegistry,
  MessengerRegistryService
>()('@blob-1/plugin-callbacks/agent/services/messenger/MessengerRegistry') {
  static readonly layer = Layer.sync(MessengerRegistry, () => {
    let implementation: MessengerImplementation | undefined
    return MessengerRegistry.of({
      set: value => {
        implementation = value
      },
      clear: () => {
        implementation = undefined
      },
      current: Effect.suspend(() =>
        implementation === undefined
          ? Effect.fail(
              new IpcError({ tag: 'error', message: 'No messenger implementation registered' }),
            )
          : Effect.succeed(implementation),
      ),
    })
  })

  static readonly layerWithMessenger = Layer.effect(
    Messenger,
    Effect.gen(function* () {
      const { client } = yield* PluginClient
      const registry = yield* MessengerRegistry
      const register = Effect.fn('Messenger.register')(function* (
        name: string,
        implementation: MessengerImplementation,
      ) {
        registry.set(implementation)
        yield* client['messenger.register']({ name }).pipe(
          Effect.mapError(toIpcError),
          Effect.onError(() => Effect.sync(() => registry.clear())),
        )
      })
      return Messenger.of({ register })
    }),
  )
}
