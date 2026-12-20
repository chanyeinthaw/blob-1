import { Context, Effect, Layer, Schema, type Scope } from 'effect'
import * as Electron from 'electron'

import { isDesktopAppUrl } from '../electron/ElectronProtocol.ts'

export class DesktopIpcUnauthorizedError extends Schema.TaggedError<DesktopIpcUnauthorizedError>()(
  'DesktopIpcUnauthorizedError',
  { channel: Schema.String },
) {}

function isTrustedSender(frame: Electron.WebFrameMain | null): boolean {
  if (!frame) return false
  return isDesktopAppUrl(frame.url)
}

export class DesktopIpc extends Context.Service<
  DesktopIpc,
  {
    readonly handle: <A, B, E, R>(
      channel: string,
      schema: Schema.Decoder<A, never>,
      handler: (input: A) => Effect.Effect<B, E, R>,
    ) => Effect.Effect<void, never, R | Scope.Scope>
    readonly handleVoid: <B, E, R>(
      channel: string,
      handler: () => Effect.Effect<B, E, R>,
    ) => Effect.Effect<void, never, R | Scope.Scope>
    readonly handleSync: <B, R>(
      channel: string,
      handler: () => Effect.Effect<B, never, R>,
    ) => Effect.Effect<void, never, R | Scope.Scope>
  }
>()('@blob-1/desktop/ipc/DesktopIpc') {
  static readonly layer = Layer.succeed(
    DesktopIpc,
    DesktopIpc.of({
      handle: Effect.fn('desktop.ipc.handle')(function* <A, B, E, R>(
        channel: string,
        schema: Schema.Decoder<A, never>,
        handler: (input: A) => Effect.Effect<B, E, R>,
      ) {
        const context = yield* Effect.context<R>()
        const runPromise = Effect.runPromiseWith(context)
        const decode = Schema.decodeUnknownEffect(schema)

        yield* Effect.acquireRelease(
          Effect.sync(() => {
            Electron.ipcMain.removeHandler(channel)
            Electron.ipcMain.handle(channel, (event, raw) => {
              if (!isTrustedSender(event.senderFrame)) {
                return Promise.reject(new DesktopIpcUnauthorizedError({ channel }))
              }
              return runPromise(decode(raw).pipe(Effect.flatMap(handler)))
            })
          }),
          () =>
            Effect.sync(() => {
              Electron.ipcMain.removeHandler(channel)
            }),
        )
      }),
      handleVoid: Effect.fn('desktop.ipc.handleVoid')(function* <B, E, R>(
        channel: string,
        handler: () => Effect.Effect<B, E, R>,
      ) {
        const context = yield* Effect.context<R>()
        const runPromise = Effect.runPromiseWith(context)

        yield* Effect.acquireRelease(
          Effect.sync(() => {
            Electron.ipcMain.removeHandler(channel)
            Electron.ipcMain.handle(channel, event => {
              if (!isTrustedSender(event.senderFrame)) {
                return Promise.reject(new DesktopIpcUnauthorizedError({ channel }))
              }
              return runPromise(handler())
            })
          }),
          () =>
            Effect.sync(() => {
              Electron.ipcMain.removeHandler(channel)
            }),
        )
      }),
      handleSync: Effect.fn('desktop.ipc.handleSync')(function* <B, R>(
        channel: string,
        handler: () => Effect.Effect<B, never, R>,
      ) {
        const context = yield* Effect.context<R>()
        const runSync = Effect.runSyncWith(context)

        const listener = (event: Electron.IpcMainEvent) => {
          if (!isTrustedSender(event.senderFrame)) {
            event.returnValue = null
            return
          }
          event.returnValue = runSync(handler())
        }

        yield* Effect.acquireRelease(
          Effect.sync(() => {
            Electron.ipcMain.removeAllListeners(channel)
            Electron.ipcMain.on(channel, listener)
          }),
          () =>
            Effect.sync(() => {
              Electron.ipcMain.removeListener(channel, listener)
            }),
        )
      }),
    }),
  )
}
