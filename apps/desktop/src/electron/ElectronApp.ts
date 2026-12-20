import { Context, Effect, Layer, Schema, type Scope } from 'effect'
import * as Electron from 'electron'

export interface ElectronAppMetadata {
  readonly appVersion: string
  readonly appPath: string
  readonly userDataPath: string
  readonly resourcesPath: string
  readonly isPackaged: boolean
  readonly isMacOS: boolean
}

export class ElectronAppWhenReadyError extends Schema.TaggedError<ElectronAppWhenReadyError>()(
  'ElectronAppWhenReadyError',
  { cause: Schema.Defect() },
) {}

export class ElectronApp extends Context.Service<
  ElectronApp,
  {
    readonly metadata: Effect.Effect<ElectronAppMetadata>
    readonly whenReady: Effect.Effect<void, ElectronAppWhenReadyError>
    readonly requestSingleInstanceLock: Effect.Effect<boolean>
    readonly quit: Effect.Effect<void>
    readonly setName: (name: string) => Effect.Effect<void>
    readonly setBadgeCount: (count: number) => Effect.Effect<void>
    readonly setApplicationMenu: (menu: Electron.Menu | null) => Effect.Effect<void>
    readonly onActivate: (listener: () => void) => Effect.Effect<void, never, Scope.Scope>
    readonly onWindowAllClosed: (listener: () => void) => Effect.Effect<void, never, Scope.Scope>
    readonly onSecondInstance: (listener: () => void) => Effect.Effect<void, never, Scope.Scope>
    readonly onBeforeQuit: (listener: () => void) => Effect.Effect<void, never, Scope.Scope>
  }
>()('@blob-1/desktop/electron/ElectronApp') {
  static readonly layer = Layer.succeed(
    ElectronApp,
    ElectronApp.of({
      metadata: Effect.sync(() => ({
        appVersion: Electron.app.getVersion(),
        appPath: Electron.app.getAppPath(),
        userDataPath: Electron.app.getPath('userData'),
        resourcesPath: process.resourcesPath,
        isPackaged: Electron.app.isPackaged,
        // oxlint-disable-next-line effect-local/no-global-process-runtime -- ElectronApp is the injected platform boundary for the desktop runtime.
        isMacOS: process.platform === 'darwin',
      })),
      whenReady: Effect.tryPromise({
        try: () => Electron.app.whenReady(),
        catch: cause => new ElectronAppWhenReadyError({ cause }),
      }),
      requestSingleInstanceLock: Effect.sync(() => Electron.app.requestSingleInstanceLock()),
      quit: Effect.sync(() => {
        Electron.app.quit()
      }),
      setName: name =>
        Effect.sync(() => {
          Electron.app.setName(name)
        }),
      setBadgeCount: count =>
        Effect.sync(() => {
          const safe = Math.max(0, Math.floor(count))
          Electron.app.setBadgeCount(safe)
          Electron.app.dock?.setBadge(safe > 0 ? (safe > 99 ? '99+' : String(safe)) : '')
        }),
      setApplicationMenu: menu =>
        Effect.sync(() => {
          Electron.Menu.setApplicationMenu(menu)
        }),
      onActivate: listener =>
        Effect.acquireRelease(
          Effect.sync(() => {
            Electron.app.on('activate', listener)
          }),
          () =>
            Effect.sync(() => {
              Electron.app.removeListener('activate', listener)
            }),
        ).pipe(Effect.asVoid),
      onWindowAllClosed: listener =>
        Effect.acquireRelease(
          Effect.sync(() => {
            Electron.app.on('window-all-closed', listener)
          }),
          () =>
            Effect.sync(() => {
              Electron.app.removeListener('window-all-closed', listener)
            }),
        ).pipe(Effect.asVoid),
      onSecondInstance: listener =>
        Effect.acquireRelease(
          Effect.sync(() => {
            Electron.app.on('second-instance', listener)
          }),
          () =>
            Effect.sync(() => {
              Electron.app.removeListener('second-instance', listener)
            }),
        ).pipe(Effect.asVoid),
      onBeforeQuit: listener =>
        Effect.acquireRelease(
          Effect.sync(() => {
            Electron.app.on('before-quit', listener)
          }),
          () =>
            Effect.sync(() => {
              Electron.app.removeListener('before-quit', listener)
            }),
        ).pipe(Effect.asVoid),
    }),
  )
}
