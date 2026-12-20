import { Context, Effect, Layer, Ref } from 'effect'
import * as Electron from 'electron'

import { isDesktopAppUrl } from './ElectronProtocol.ts'

export interface WindowBounds {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface WindowOpenOptions {
  readonly url: string
  readonly preloadPath: string
  readonly isMacOS: boolean
  readonly bounds?: WindowBounds
  readonly onBoundsChange: (bounds: WindowBounds) => void
  readonly onFocus?: () => void
}

interface ActiveAuthContext {
  readonly origin: string | null
  readonly host: string | null
  readonly token: string | null
}

function matchesAuthTarget(rawUrl: string, targetHost: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    const isHttpOrWs =
      parsed.protocol === 'http:' ||
      parsed.protocol === 'https:' ||
      parsed.protocol === 'ws:' ||
      parsed.protocol === 'wss:'
    return isHttpOrWs && parsed.host === targetHost
  } catch {
    return false
  }
}

function isDownloadUrl(rawUrl: string, activeOrigin: string | null): boolean {
  if (!activeOrigin || !rawUrl.startsWith(activeOrigin)) return false
  try {
    const parsed = new URL(rawUrl)
    return parsed.pathname === '/api/backup/download' || parsed.searchParams.get('download') === '1'
  } catch {
    return false
  }
}

function focusWindow(win: Electron.BrowserWindow) {
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

export class ElectronWindow extends Context.Service<
  ElectronWindow,
  {
    readonly openOrFocus: (options: WindowOpenOptions) => Effect.Effect<void>
    readonly focus: Effect.Effect<void>
    readonly reload: Effect.Effect<void>
    readonly send: <A>(channel: string, payload?: A) => Effect.Effect<void>
    readonly setAuthContext: (origin: string | null, token: string | null) => Effect.Effect<void>
  }
>()('@blob-1/desktop/electron/ElectronWindow') {
  static readonly layer = Layer.effect(
    ElectronWindow,
    Effect.gen(function* () {
      const windowRef = yield* Ref.make<Electron.BrowserWindow | null>(null)
      const runSync = Effect.runSyncWith(yield* Effect.context<never>())
      let authContext: ActiveAuthContext = { origin: null, host: null, token: null }
      let headerHookInstalled = false

      const installAuthHeaderHook = (session: Electron.Session) => {
        if (headerHookInstalled) return
        headerHookInstalled = true
        session.webRequest.onBeforeSendHeaders(
          { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
          (details, callback) => {
            const { host, token } = authContext
            if (host !== null && token !== null && matchesAuthTarget(details.url, host)) {
              callback({
                requestHeaders: {
                  ...details.requestHeaders,
                  Authorization: `Bearer ${token}`,
                },
              })
              return
            }
            callback({ requestHeaders: details.requestHeaders })
          },
        )
      }

      const openOrFocus = Effect.fn('desktop.window.openOrFocus')(function* (
        options: WindowOpenOptions,
      ) {
        const existing = yield* Ref.get(windowRef)
        if (existing && !existing.isDestroyed()) {
          focusWindow(existing)
          return
        }

        installAuthHeaderHook(Electron.session.defaultSession)

        const browserOptions: Electron.BrowserWindowConstructorOptions = {
          width: Math.max(1024, options.bounds?.width ?? 1200),
          height: options.bounds?.height ?? 820,
          minWidth: 1024,
          minHeight: 520,
          title: 'Blob-1',
          backgroundColor: '#efeff0',
          show: false,
          webPreferences: {
            preload: options.preloadPath,
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
          },
        }
        if (options.isMacOS) {
          browserOptions.titleBarStyle = 'hiddenInset'
          browserOptions.trafficLightPosition = { x: 14, y: 12 }
        }
        if (options.bounds) {
          browserOptions.x = options.bounds.x
          browserOptions.y = options.bounds.y
        }
        const win = new Electron.BrowserWindow(browserOptions)

        let boundsTimer: ReturnType<typeof setTimeout> | undefined
        const scheduleBoundsSave = () => {
          if (win.isDestroyed() || win.isMinimized() || win.isMaximized()) return
          clearTimeout(boundsTimer)
          boundsTimer = setTimeout(() => {
            if (!win.isDestroyed()) options.onBoundsChange(win.getBounds())
          }, 300)
        }

        win.on('resize', scheduleBoundsSave)
        win.on('move', scheduleBoundsSave)
        win.on('focus', () => {
          options.onFocus?.()
        })
        win.once('ready-to-show', () => {
          if (!win.isDestroyed()) win.show()
        })
        win.on('closed', () => {
          clearTimeout(boundsTimer)
          runSync(Ref.set(windowRef, null))
        })

        win.webContents.setWindowOpenHandler(({ url }) => {
          if (isDownloadUrl(url, authContext.origin)) {
            win.webContents.downloadURL(url)
            return { action: 'deny' }
          }
          if (url.startsWith('http://') || url.startsWith('https://')) {
            void Electron.shell.openExternal(url)
          }
          return { action: 'deny' }
        })

        win.webContents.on('will-navigate', (event, url) => {
          if (isDesktopAppUrl(url)) return
          event.preventDefault()
          if (isDownloadUrl(url, authContext.origin)) {
            win.webContents.downloadURL(url)
            return
          }
          if (url.startsWith('http://') || url.startsWith('https://')) {
            void Electron.shell.openExternal(url)
          }
        })

        yield* Ref.set(windowRef, win)
        yield* Effect.promise(() => win.loadURL(options.url))
      })

      const focus = Effect.gen(function* () {
        const win = yield* Ref.get(windowRef)
        if (win && !win.isDestroyed()) focusWindow(win)
      })

      const reload = Effect.gen(function* () {
        const win = yield* Ref.get(windowRef)
        if (win && !win.isDestroyed()) win.webContents.reloadIgnoringCache()
      })

      const send = <A>(channel: string, payload?: A) =>
        Effect.gen(function* () {
          const win = yield* Ref.get(windowRef)
          if (!win || win.isDestroyed()) return
          if (payload === undefined) {
            win.webContents.send(channel)
          } else {
            win.webContents.send(channel, payload)
          }
        })

      const setAuthContext = (origin: string | null, token: string | null) =>
        Effect.sync(() => {
          let host: string | null = null
          if (origin !== null) {
            try {
              host = new URL(origin).host
            } catch {
              host = null
            }
          }
          authContext = { origin, host, token }
        })

      return ElectronWindow.of({ openOrFocus, focus, reload, send, setAuthContext })
    }),
  )
}
