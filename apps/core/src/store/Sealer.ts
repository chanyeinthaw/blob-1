import { Context, Effect, Layer } from 'effect'

import type { DerivedKey, SealError, UnsealError } from './crypto.ts'
import { seal, unseal } from './crypto.ts'

export interface SealerService {
  readonly seal: (plaintext: string) => Effect.Effect<string, SealError>
  readonly unseal: (stored: string) => Effect.Effect<string, UnsealError>
}

export class Sealer extends Context.Service<Sealer, SealerService>()('@blob-1/core/store/Sealer') {
  static readonly layer = (key: DerivedKey) =>
    Layer.succeed(
      Sealer,
      Sealer.of({
        seal: Effect.fn('Sealer.seal')(function* (plaintext: string) {
          return yield* seal(key, plaintext)
        }),
        unseal: Effect.fn('Sealer.unseal')(function* (stored: string) {
          return yield* unseal(key, stored)
        }),
      }),
    )
}
