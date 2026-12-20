import type { PresenceState } from '@blob-1/contracts'
import { Clock, Context, Effect, Layer } from 'effect'

interface PresenceEntry {
  state: PresenceState
  lastActiveAt: number
}

const makePresence = Effect.gen(function* () {
  const clock = yield* Clock.Clock
  const clients = new Map<string, PresenceEntry>()

  return {
    connect: (id: string) =>
      clock.currentTimeMillis.pipe(
        Effect.map(now => {
          clients.set(id, { state: 'active', lastActiveAt: now })
        }),
      ),
    report: (id: string, state: PresenceState) =>
      clock.currentTimeMillis.pipe(
        Effect.map(now => {
          const prev = clients.get(id)
          clients.set(id, {
            state,
            lastActiveAt: state === 'active' ? now : (prev?.lastActiveAt ?? 0),
          })
        }),
      ),
    touch: (id: string) =>
      clock.currentTimeMillis.pipe(
        Effect.map(now => {
          clients.set(id, { state: 'active', lastActiveAt: now })
        }),
      ),
    disconnect: (id: string) =>
      Effect.sync(() => {
        clients.delete(id)
      }),
    hasActiveClient: (timeoutSeconds: number) =>
      clock.currentTimeMillis.pipe(
        Effect.map(now => {
          const cutoff = now - timeoutSeconds * 1000
          for (const entry of clients.values()) {
            if (entry.state === 'active' && entry.lastActiveAt > cutoff) return true
          }
          return false
        }),
      ),
  }
})

export class Presence extends Context.Service<Presence, Effect.Success<typeof makePresence>>()(
  '@blob-1/messenger/presence',
) {}

export const PresenceLive = Layer.effect(Presence, makePresence)
