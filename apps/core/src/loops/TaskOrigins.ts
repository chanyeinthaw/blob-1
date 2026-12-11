import { Context, Effect, Layer, Ref } from 'effect'

import type { TurnOrigin } from '../toolkit/Tool.ts'

export interface TaskOriginsService {
  readonly set: (sessionId: string, origin: TurnOrigin) => Effect.Effect<void>
  readonly get: (sessionId: string) => Effect.Effect<TurnOrigin | undefined>
  readonly clear: (sessionId: string) => Effect.Effect<void>
}

export class TaskOrigins extends Context.Service<TaskOrigins, TaskOriginsService>()(
  '@blob-1/core/loops/TaskOrigins',
) {
  static readonly layer = Layer.effect(
    TaskOrigins,
    Effect.gen(function* () {
      const origins = yield* Ref.make<ReadonlyMap<string, TurnOrigin>>(new Map())
      const set = Effect.fn('TaskOrigins.set')((sessionId: string, origin: TurnOrigin) =>
        Ref.update(origins, current => new Map(current).set(sessionId, origin)),
      )
      const get = Effect.fn('TaskOrigins.get')((sessionId: string) =>
        Ref.get(origins).pipe(Effect.map(current => current.get(sessionId))),
      )
      const clear = Effect.fn('TaskOrigins.clear')((sessionId: string) =>
        Ref.update(origins, current => {
          const next = new Map(current)
          next.delete(sessionId)
          return next
        }),
      )
      return TaskOrigins.of({ set, get, clear })
    }),
  )
}
