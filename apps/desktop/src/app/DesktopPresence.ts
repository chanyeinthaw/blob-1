import type { PresenceState } from '@blob-1/contracts'
import { Context, Effect, Layer, Ref, Schedule, type Scope } from 'effect'

import { ElectronPowerMonitor } from '../electron/ElectronPowerMonitor.ts'
import { ElectronWindow } from '../electron/ElectronWindow.ts'
import { DESKTOP_PRESENCE_CHANGED } from '../ipc/channels.ts'

const ACTIVE_IDLE_THRESHOLD_SECONDS = 30
const HEARTBEAT_TICKS = 3 // 3 * 5s = 15s active heartbeat while OS is active

export class DesktopPresence extends Context.Service<
  DesktopPresence,
  {
    readonly current: Effect.Effect<PresenceState>
    readonly start: Effect.Effect<void, never, Scope.Scope>
  }
>()('@blob-1/desktop/app/DesktopPresence') {
  static readonly layer = Layer.effect(
    DesktopPresence,
    Effect.gen(function* () {
      const powerMonitor = yield* ElectronPowerMonitor
      const electronWindow = yield* ElectronWindow
      const stateRef = yield* Ref.make<PresenceState>('active')
      const lockedRef = yield* Ref.make(false)
      const suspendedRef = yield* Ref.make(false)
      const activeTickRef = yield* Ref.make(0)

      const emitState = Effect.fn('desktop.presence.emit')(function* (
        next: PresenceState,
        force: boolean,
      ) {
        const prev = yield* Ref.get(stateRef)
        if (!force && prev === next) return
        yield* Ref.set(stateRef, next)
        yield* electronWindow.send(DESKTOP_PRESENCE_CHANGED, next)
      })

      const pollOnce = Effect.gen(function* () {
        const locked = yield* Ref.get(lockedRef)
        const suspended = yield* Ref.get(suspendedRef)
        if (locked || suspended) {
          yield* emitState('idle', false)
          return
        }
        const idleSeconds = yield* powerMonitor.getSystemIdleTime
        if (idleSeconds < ACTIVE_IDLE_THRESHOLD_SECONDS) {
          const ticks = yield* Ref.updateAndGet(activeTickRef, n => n + 1)
          const heartbeat = ticks % HEARTBEAT_TICKS === 0
          yield* emitState('active', heartbeat)
        } else {
          yield* Ref.set(activeTickRef, 0)
          yield* emitState('idle', false)
        }
      })

      const start = Effect.gen(function* () {
        const runFork = Effect.runForkWith(yield* Effect.context<never>())
        yield* powerMonitor.onLockScreen(() => {
          runFork(Ref.set(lockedRef, true).pipe(Effect.andThen(emitState('idle', true))))
        })
        yield* powerMonitor.onUnlockScreen(() => {
          runFork(Ref.set(lockedRef, false).pipe(Effect.andThen(emitState('active', true))))
        })
        yield* powerMonitor.onSuspend(() => {
          runFork(Ref.set(suspendedRef, true).pipe(Effect.andThen(emitState('idle', true))))
        })
        yield* powerMonitor.onResume(() => {
          runFork(Ref.set(suspendedRef, false).pipe(Effect.andThen(emitState('active', true))))
        })
        yield* Effect.repeat(pollOnce, Schedule.spaced('5 seconds')).pipe(Effect.forkScoped)
      })

      return DesktopPresence.of({
        current: Ref.get(stateRef),
        start,
      })
    }),
  )
}
