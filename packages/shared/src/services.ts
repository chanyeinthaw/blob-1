import { Clock, Context, Effect, PubSub, Schema } from 'effect'

export class Problem extends Schema.TaggedError<Problem, { readonly brand: unique symbol }>()(
  'Problem',
  { message: Schema.String, status: Schema.Int },
) {}
export const problem = (message: string, status = 400) => new Problem({ message, status })
export class Settings extends Context.Service<
  Settings,
  {
    dataDir: string
    workspace: string
    skillsDir: string
    publicUrl: string | null
    extensionUrl: string
  }
>()('@blob-1/shared/services/Settings') {}
export class Changes extends Context.Service<Changes, PubSub.PubSub<string>>()(
  '@blob-1/shared/services/Changes',
) {}
export const changed = Effect.fn('changed')(function* (topic: string) {
  yield* PubSub.publish(yield* Changes, topic)
})
export const now = Clock.currentTimeMillis.pipe(Effect.map(ms => Math.floor(ms / 1000)))

export class Actions extends Context.Service<
  Actions,
  (name: string, args: Schema.JsonObject) => Effect.Effect<string, Problem>
>()('@blob-1/shared/services/Actions') {}

export const ok = { ok: true }
