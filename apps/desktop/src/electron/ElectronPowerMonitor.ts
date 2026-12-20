import { Context, Effect, Layer, type Scope } from 'effect'
import * as Electron from 'electron'

export class ElectronPowerMonitor extends Context.Service<
  ElectronPowerMonitor,
  {
    readonly getSystemIdleTime: Effect.Effect<number>
    readonly onLockScreen: (listener: () => void) => Effect.Effect<void, never, Scope.Scope>
    readonly onUnlockScreen: (listener: () => void) => Effect.Effect<void, never, Scope.Scope>
    readonly onSuspend: (listener: () => void) => Effect.Effect<void, never, Scope.Scope>
    readonly onResume: (listener: () => void) => Effect.Effect<void, never, Scope.Scope>
  }
>()('@blob-1/desktop/electron/ElectronPowerMonitor') {
  static readonly layer = Layer.succeed(
    ElectronPowerMonitor,
    ElectronPowerMonitor.of({
      getSystemIdleTime: Effect.sync(() => Electron.powerMonitor.getSystemIdleTime()),
      onLockScreen: listener =>
        Effect.acquireRelease(
          Effect.sync(() => {
            Electron.powerMonitor.on('lock-screen', listener)
          }),
          () =>
            Effect.sync(() => {
              Electron.powerMonitor.removeListener('lock-screen', listener)
            }),
        ).pipe(Effect.asVoid),
      onUnlockScreen: listener =>
        Effect.acquireRelease(
          Effect.sync(() => {
            Electron.powerMonitor.on('unlock-screen', listener)
          }),
          () =>
            Effect.sync(() => {
              Electron.powerMonitor.removeListener('unlock-screen', listener)
            }),
        ).pipe(Effect.asVoid),
      onSuspend: listener =>
        Effect.acquireRelease(
          Effect.sync(() => {
            Electron.powerMonitor.on('suspend', listener)
          }),
          () =>
            Effect.sync(() => {
              Electron.powerMonitor.removeListener('suspend', listener)
            }),
        ).pipe(Effect.asVoid),
      onResume: listener =>
        Effect.acquireRelease(
          Effect.sync(() => {
            Electron.powerMonitor.on('resume', listener)
          }),
          () =>
            Effect.sync(() => {
              Electron.powerMonitor.removeListener('resume', listener)
            }),
        ).pipe(Effect.asVoid),
    }),
  )
}
