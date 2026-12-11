import { Context, Effect, Layer, Schema, Stream } from 'effect'

import { PluginClient } from '../internal.ts'
import { toIpcError, type IpcError } from '../ipc.ts'
import type {
  CompletionRequest,
  CompletionResponse,
  LlmCompletionChunk,
  LlmRole,
} from '../protocol/index.ts'

export class LlmCompletionError extends Schema.TaggedError<
  LlmCompletionError,
  { readonly brand: unique symbol }
>()('LlmCompletionError', { message: Schema.String }) {}

export interface LlmService {
  readonly stream: (
    role: LlmRole,
    input: CompletionRequest,
  ) => Stream.Stream<LlmCompletionChunk, IpcError>
  readonly complete: (
    role: LlmRole,
    input: CompletionRequest,
  ) => Effect.Effect<CompletionResponse, IpcError | LlmCompletionError>
}

export class Llm extends Context.Service<Llm, LlmService>()(
  '@blob-1/plugin-callbacks/agent/services/llm',
) {
  static readonly stream = (role: LlmRole, input: CompletionRequest) =>
    Stream.unwrap(Effect.map(Llm, service => service.stream(role, input)))
  static readonly complete = (role: LlmRole, input: CompletionRequest) =>
    Effect.flatMap(Llm, service => service.complete(role, input))

  static readonly layer = Layer.effect(
    Llm,
    Effect.gen(function* () {
      const { client } = yield* PluginClient
      const streamCompletion = (role: LlmRole, input: CompletionRequest) =>
        client['llm.complete']({ role, request: input }).pipe(Stream.mapError(toIpcError))
      const complete = Effect.fn('Llm.complete')(function* (
        role: LlmRole,
        input: CompletionRequest,
      ) {
        const chunks = yield* Stream.runCollect(streamCompletion(role, input))
        for (const chunk of chunks) {
          if (chunk.type === 'done') return chunk.response
        }
        return yield* new LlmCompletionError({
          message: 'LLM completion ended without a done chunk',
        })
      })
      return Llm.of({ stream: streamCompletion, complete })
    }),
  )
}
