import { Effect } from 'effect'
import { Digest, SecureRandom } from 'effect/crypto'
import { Hex } from 'effect/encoding'

export const random = Effect.fn('random')(function* (size: number) {
  return yield* (yield* SecureRandom.SecureRandom).randomBytes(size)
})
export const token = random(32).pipe(Effect.map(Hex.encode))
export const sha = Effect.fn('sha')(function* (data: Uint8Array) {
  return yield* (yield* Digest.Digest).digest(Digest.sha256, data)
})
