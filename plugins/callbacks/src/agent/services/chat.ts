import { Context, Effect, Layer } from 'effect'

import { PluginClient } from '../internal.ts'
import { toIpcError, type IpcError } from '../ipc.ts'
import type { AgentInput } from '../protocol/index.ts'

export interface ChatService {
  readonly wake: (input: AgentInput) => Effect.Effect<void, IpcError>
  readonly steer: (input: AgentInput) => Effect.Effect<void, IpcError>
}

export class Chat extends Context.Service<Chat, ChatService>()(
  '@blob-1/plugin-callbacks/agent/services/chat',
) {
  static readonly wake = Effect.fn('Chat.wake')((input: AgentInput) =>
    Effect.flatMap(Chat, service => service.wake(input)),
  )
  static readonly steer = Effect.fn('Chat.steer')((input: AgentInput) =>
    Effect.flatMap(Chat, service => service.steer(input)),
  )

  static readonly layer = Layer.effect(
    Chat,
    Effect.gen(function* () {
      const { client } = yield* PluginClient
      return Chat.of({
        wake: Effect.fn('Chat.wake')((input: AgentInput) =>
          client['agent.wake']({ input }).pipe(Effect.mapError(toIpcError), Effect.asVoid),
        ),
        steer: Effect.fn('Chat.steer')((input: AgentInput) =>
          client['agent.steer']({ input }).pipe(Effect.mapError(toIpcError), Effect.asVoid),
        ),
      })
    }),
  )
}
