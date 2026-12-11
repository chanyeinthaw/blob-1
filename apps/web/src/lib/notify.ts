import { Context, Effect, Layer } from 'effect'
import { toast } from 'sonner'

export interface NotifyService {
  readonly error: (message: string) => Effect.Effect<void>
}

export class Notify extends Context.Service<Notify, NotifyService>()('@blob-1/web/lib/notify') {}

export const notifyLive = Layer.succeed(
  Notify,
  Notify.of({
    error: Effect.fn('Notify.error')(message => Effect.sync(() => toast.error(message))),
  }),
)
