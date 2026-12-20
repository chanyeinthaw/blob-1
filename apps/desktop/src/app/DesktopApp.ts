import type { DesktopConnectResult } from '@blob-1/contracts'
import { Config, Deferred, Effect, Option, Path, Schedule, Schema } from 'effect'
import * as Electron from 'electron'

import { ElectronApp } from '../electron/ElectronApp.ts'
import { ElectronNotification } from '../electron/ElectronNotification.ts'
import { ElectronProtocol, getDesktopScheme, getDesktopUrl } from '../electron/ElectronProtocol.ts'
import { ElectronWindow } from '../electron/ElectronWindow.ts'
import { DesktopIpc } from '../ipc/DesktopIpc.ts'
import {
  DESKTOP_APPLY_WEB_UPDATE,
  DESKTOP_CHECK_WEB_UPDATE,
  DESKTOP_CONNECT_SERVER,
  DESKTOP_GET_PRESENCE,
  DESKTOP_GET_SERVER_URL_SYNC,
  DESKTOP_GET_WEB_UPDATE_STATE,
  DESKTOP_NAVIGATE,
  DESKTOP_SAVE_TOKEN,
  DESKTOP_SET_UNREAD_COUNT,
  DESKTOP_SHOW_NOTIFICATION,
  DESKTOP_SWITCH_SERVER,
} from '../ipc/channels.ts'
import { DesktopPresence } from './DesktopPresence.ts'
import { ServerConfigStore } from './ServerConfigStore.ts'
import { WebBundleUpdater } from './WebBundleUpdater.ts'

const SessionProbeSchema = Schema.Struct({
  state: Schema.Literals(['setup', 'locked', 'unauthenticated', 'authenticated']),
})
const decodeSessionProbe = Schema.decodeUnknownOption(SessionProbeSchema)

const NotificationPayloadSchema = Schema.Struct({
  title: Schema.String,
  body: Schema.String,
  url: Schema.String,
  tag: Schema.String,
})

function normalizeServerOrigin(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
  const candidate = hasScheme
    ? trimmed
    : /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(trimmed)
      ? `http://${trimmed}`
      : `https://${trimmed}`
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.origin
  } catch {
    return null
  }
}

const probeServer = (origin: string): Effect.Effect<DesktopConnectResult> =>
  Effect.tryPromise({
    try: async (): Promise<DesktopConnectResult> => {
      const response = await Electron.net.fetch(`${origin}/api/session`, {
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) {
        return { ok: false, error: `Server responded with HTTP ${response.status}.` }
      }
      const body = await response.json()
      if (Option.isNone(decodeSessionProbe(body))) {
        return { ok: false, error: 'URL does not look like a Blob-1 server.' }
      }
      return { ok: true, url: origin }
    },
    catch: () =>
      ({ ok: false, error: `Could not reach ${origin}.` }) satisfies DesktopConnectResult,
  }).pipe(Effect.catch(err => Effect.succeed(err)))

function buildMenu(isMacOS: boolean, onSwitchServer: () => void): Electron.Menu {
  const switchItem: Electron.MenuItemConstructorOptions = {
    label: 'Switch Server…',
    accelerator: 'CmdOrCtrl+Shift+S',
    click: onSwitchServer,
  }
  const template: Array<Electron.MenuItemConstructorOptions> = isMacOS
    ? [
        {
          label: 'Blob-1',
          submenu: [
            { role: 'about' },
            { type: 'separator' },
            switchItem,
            { type: 'separator' },
            { role: 'services' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' },
          ],
        },
        { role: 'editMenu' },
        { role: 'viewMenu' },
        { role: 'windowMenu' },
      ]
    : [
        {
          label: 'File',
          submenu: [switchItem, { type: 'separator' }, { role: 'quit' }],
        },
        { role: 'editMenu' },
        { role: 'viewMenu' },
      ]
  return Electron.Menu.buildFromTemplate(template)
}

export const run = Effect.scoped(
  Effect.gen(function* () {
    const app = yield* ElectronApp
    const protocol = yield* ElectronProtocol
    const electronWindow = yield* ElectronWindow
    const notification = yield* ElectronNotification
    const ipc = yield* DesktopIpc
    const configStore = yield* ServerConfigStore
    const presence = yield* DesktopPresence
    const webUpdater = yield* WebBundleUpdater
    const path = yield* Path.Path

    const gotLock = yield* app.requestSingleInstanceLock
    if (!gotLock) {
      yield* app.quit
      return
    }

    yield* app.setName('Blob-1')
    yield* app.whenReady

    const meta = yield* app.metadata
    const devServerUrlRaw = yield* Config.String('VITE_DEV_SERVER_URL').pipe(Config.withDefault(''))
    const devServerUrl = devServerUrlRaw.trim()
    const isDevelopment = devServerUrl.length > 0

    const scheme = getDesktopScheme(isDevelopment)
    const appUrl = getDesktopUrl(isDevelopment)
    const preloadPath = path.join(meta.appPath, 'dist-electron', 'preload.cjs')

    yield* webUpdater.init(isDevelopment)

    yield* protocol.registerDesktopProtocol(
      isDevelopment
        ? { scheme, targetOrigin: new URL(devServerUrl) }
        : {
            scheme,
            assetDirectory: webUpdater.assetDirectoryRef,
          },
    )

    const syncAuthContext = Effect.gen(function* () {
      const origin = yield* configStore.getServerUrl
      const token = origin ? yield* configStore.getToken(origin) : null
      yield* electronWindow.setAuthContext(origin, token)
    })

    yield* syncAuthContext

    const services = yield* Effect.context<
      ElectronApp | ElectronWindow | ServerConfigStore | WebBundleUpdater
    >()
    const runFork = Effect.runForkWith(services)

    const openMainWindow = Effect.gen(function* () {
      const cfg = yield* configStore.get
      const baseOptions = {
        url: appUrl,
        preloadPath,
        isMacOS: meta.isMacOS,
        onBoundsChange: (bounds: NonNullable<typeof cfg.bounds>) => {
          runFork(configStore.setBounds(bounds))
        },
        onFocus: () => {
          runFork(webUpdater.check({ throttled: true }))
        },
      }
      yield* electronWindow.openOrFocus(
        cfg.bounds ? { ...baseOptions, bounds: cfg.bounds } : baseOptions,
      )
    })

    yield* ipc.handleSync(DESKTOP_GET_SERVER_URL_SYNC, () => configStore.getServerUrl)

    yield* ipc.handle(DESKTOP_CONNECT_SERVER, Schema.String, rawUrl =>
      Effect.gen(function* () {
        const origin = normalizeServerOrigin(rawUrl)
        if (!origin) {
          return {
            ok: false,
            error: 'Enter a valid http:// or https:// URL.',
          } satisfies DesktopConnectResult
        }
        const result = yield* probeServer(origin)
        if (!result.ok) return result
        yield* configStore.setServerUrl(origin)
        yield* syncAuthContext
        runFork(webUpdater.syncForServer(origin))
        return result
      }),
    )

    yield* ipc.handle(DESKTOP_SAVE_TOKEN, Schema.NullOr(Schema.String), token =>
      Effect.gen(function* () {
        const origin = yield* configStore.getServerUrl
        if (!origin) return
        yield* configStore.setToken(origin, token)
        yield* electronWindow.setAuthContext(origin, token)
      }),
    )

    yield* ipc.handleVoid(DESKTOP_GET_PRESENCE, () => presence.current)

    yield* ipc.handle(DESKTOP_SHOW_NOTIFICATION, NotificationPayloadSchema, input =>
      notification.show(input, url => {
        runFork(
          electronWindow.focus.pipe(Effect.andThen(electronWindow.send(DESKTOP_NAVIGATE, url))),
        )
      }),
    )

    yield* ipc.handle(DESKTOP_SET_UNREAD_COUNT, Schema.Finite, count => app.setBadgeCount(count))

    yield* ipc.handleVoid(DESKTOP_GET_WEB_UPDATE_STATE, () => webUpdater.getState)
    yield* ipc.handleVoid(DESKTOP_CHECK_WEB_UPDATE, () => webUpdater.check())
    yield* ipc.handleVoid(DESKTOP_APPLY_WEB_UPDATE, () => webUpdater.apply)

    const menu = buildMenu(meta.isMacOS, () => {
      runFork(openMainWindow.pipe(Effect.andThen(electronWindow.send(DESKTOP_SWITCH_SERVER))))
    })
    yield* app.setApplicationMenu(menu)

    const quitDeferred = yield* Deferred.make<void>()

    yield* app.onSecondInstance(() => {
      runFork(openMainWindow)
    })
    yield* app.onActivate(() => {
      runFork(openMainWindow)
    })
    yield* app.onWindowAllClosed(() => {
      if (!meta.isMacOS) {
        runFork(app.quit)
      }
    })
    yield* app.onBeforeQuit(() => {
      runFork(Deferred.succeed(quitDeferred, undefined).pipe(Effect.asVoid))
    })

    yield* presence.start
    yield* openMainWindow
    yield* webUpdater.check().pipe(Effect.repeat(Schedule.spaced('5 minutes')), Effect.forkScoped)
    yield* Deferred.await(quitDeferred)
  }),
)
