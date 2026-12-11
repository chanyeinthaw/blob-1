import { Context, Effect, Layer } from 'effect'

import { PluginClient } from '../internal.ts'
import { toIpcError, type IpcError } from '../ipc.ts'
import type { DecisionRequest, DecisionResponse } from '../protocol/index.ts'

export interface DecisionService {
  readonly decide: (input: DecisionRequest) => Effect.Effect<DecisionResponse, IpcError>
}

export class Decision extends Context.Service<Decision, DecisionService>()(
  '@blob-1/plugin-callbacks/agent/services/decision',
) {
  static readonly decide = Effect.fn('Decision.decide')((input: DecisionRequest) =>
    Effect.flatMap(Decision, service => service.decide(input)),
  )

  static readonly layer = Layer.effect(
    Decision,
    Effect.gen(function* () {
      const { client } = yield* PluginClient
      return Decision.of({
        decide: Effect.fn('Decision.decide')((input: DecisionRequest) =>
          client['decision.decide'](input).pipe(Effect.mapError(toIpcError)),
        ),
      })
    }),
  )
}
