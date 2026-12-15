import { Clock, Deferred, Effect, Fiber } from 'effect'
import type { Extension } from '@blob-1/extensions/sdk'

const quietMs = 1500
const maxWaitMs = 5000

interface Pending<A> {
  readonly firstAt: number
  readonly items: A[]
  timer: Fiber.Fiber<void> | null
}

export interface Bursts<A> {
  readonly add: (key: string, item: A) => Effect.Effect<void, never, Extension>
  readonly settle: (key: string) => Effect.Effect<void, never, Extension>
}

export const makeBursts = <A>(
  order: (a: A, b: A) => number,
  decide: (items: readonly A[]) => Effect.Effect<void, never, Extension>,
): Bursts<A> => {
  const pending = new Map<string, Pending<A>>()
  const running = new Map<string, Deferred.Deferred<void>>()

  const flush = Effect.fn('Discord.flushBurst')(function* (key: string) {
    const burst = pending.get(key)
    if (!burst) return
    pending.delete(key)
    if (burst.timer) yield* Fiber.interrupt(burst.timer)
    const done = yield* Deferred.make<void>()
    running.set(key, done)
    yield* decide(burst.items.toSorted(order)).pipe(
      Effect.ensuring(
        Effect.suspend(() => {
          if (running.get(key) === done) running.delete(key)
          return Deferred.succeed(done, undefined)
        }),
      ),
    )
  })

  const add = Effect.fn('Discord.addBurst')(function* (key: string, item: A) {
    const now = yield* Clock.currentTimeMillis
    const burst = pending.get(key) ?? { firstAt: now, items: [], timer: null }
    pending.set(key, burst)
    burst.items.push(item)
    if (burst.timer) yield* Fiber.interrupt(burst.timer)
    const wait = Math.max(0, Math.min(quietMs, burst.firstAt + maxWaitMs - now))
    burst.timer = yield* Effect.sleep(wait).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          burst.timer = null
          return flush(key)
        }),
      ),
      Effect.forkDetach,
    )
  })

  const settle = Effect.fn('Discord.settleBurst')(function* (key: string) {
    yield* flush(key)
    const inFlight = running.get(key)
    if (inFlight) yield* Deferred.await(inFlight)
  })

  return { add, settle }
}
