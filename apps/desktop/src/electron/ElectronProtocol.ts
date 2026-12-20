import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Ref,
  Schedule,
  Schema,
  type Scope,
} from 'effect'
import * as Electron from 'electron'

export const DESKTOP_PRODUCTION_SCHEME = 'blob1'
export const DESKTOP_DEVELOPMENT_SCHEME = 'blob1-dev'
export const DESKTOP_HOST = 'app'

export type DesktopScheme = typeof DESKTOP_PRODUCTION_SCHEME | typeof DESKTOP_DEVELOPMENT_SCHEME

export function isDesktopAppUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return (
      (parsed.protocol === `${DESKTOP_PRODUCTION_SCHEME}:` ||
        parsed.protocol === `${DESKTOP_DEVELOPMENT_SCHEME}:`) &&
      parsed.host === DESKTOP_HOST
    )
  } catch {
    return false
  }
}

export function getDesktopScheme(isDevelopment: boolean): DesktopScheme {
  return isDevelopment ? DESKTOP_DEVELOPMENT_SCHEME : DESKTOP_PRODUCTION_SCHEME
}

export function getDesktopUrl(isDevelopment: boolean): string {
  return `${getDesktopScheme(isDevelopment)}://${DESKTOP_HOST}/`
}

export type DesktopProtocolRegistrationInput = {
  readonly scheme: DesktopScheme
} & ({ readonly targetOrigin: URL } | { readonly assetDirectory: Ref.Ref<string> })

export class ElectronProtocolRegistrationError extends Schema.TaggedError<ElectronProtocolRegistrationError>()(
  'ElectronProtocolRegistrationError',
  { scheme: Schema.String, cause: Schema.Defect() },
) {}

class ElectronProtocolFetchError extends Schema.TaggedError<ElectronProtocolFetchError>()(
  'ElectronProtocolFetchError',
  { cause: Schema.Defect() },
) {}

const MIME_TYPES = new Map<string, string>([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.ico', 'image/x-icon'],
  ['.woff2', 'font/woff2'],
  ['.woff', 'font/woff'],
  ['.json', 'application/json; charset=utf-8'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
])

const HOP_BY_HOP_HEADERS = new Set([
  'host',
  'origin',
  'referer',
  'connection',
  'content-length',
  'accept-encoding',
  'upgrade-insecure-requests',
])

function makeDesktopContentSecurityPolicy(input: DesktopProtocolRegistrationInput): string {
  const isDev = 'targetOrigin' in input
  return [
    "default-src 'self'",
    "base-uri 'self'",
    isDev ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'" : "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "img-src 'self' data: blob: http: https:",
    "media-src 'self' data: blob: http: https:",
    "connect-src 'self' http: https: ws: wss:",
    "frame-src 'self' data: blob: http: https:",
    "form-action 'self'",
  ].join('; ')
}

function withContentSecurityPolicy(response: Response, policy: string): Response {
  const headers = new Headers(response.headers)
  headers.set('Content-Security-Policy', policy)
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

// Must run synchronously before Electron emits ready.
export const layerSchemePrivileges = Layer.effectDiscard(
  Effect.sync(() => {
    Electron.protocol.registerSchemesAsPrivileged([
      {
        scheme: DESKTOP_PRODUCTION_SCHEME,
        privileges: {
          standard: true,
          secure: true,
          supportFetchAPI: true,
          corsEnabled: true,
          stream: true,
          codeCache: true,
        },
      },
      {
        scheme: DESKTOP_DEVELOPMENT_SCHEME,
        privileges: {
          standard: true,
          secure: true,
          supportFetchAPI: true,
          corsEnabled: true,
          stream: true,
        },
      },
    ])
  }),
)

const netFetch = (url: string, init: RequestInit) =>
  Effect.tryPromise({
    try: () => Electron.net.fetch(url, init),
    catch: cause => new ElectronProtocolFetchError({ cause }),
  })

const fetchWithRetry = (url: string, init: RequestInit) =>
  netFetch(url, init).pipe(
    Effect.retry({ schedule: Schedule.exponential('50 millis', 3), times: 2 }),
  )

const proxyDevRequest = Effect.fn('desktop.protocol.proxyDevRequest')(function* (
  request: Request,
  targetOrigin: URL,
  csp: string,
) {
  const requestUrl = new URL(request.url)
  if (requestUrl.host !== DESKTOP_HOST) return new Response(null, { status: 404 })

  const targetUrl = new URL(targetOrigin)
  targetUrl.pathname = requestUrl.pathname
  targetUrl.search = requestUrl.search

  const headers = new Headers(request.headers)
  const headersToRemove: Array<string> = []
  for (const name of headers.keys()) {
    if (HOP_BY_HOP_HEADERS.has(name) || name.startsWith('sec-fetch-')) {
      headersToRemove.push(name)
    }
  }
  for (const name of headersToRemove) {
    headers.delete(name)
  }

  const init: RequestInit = { method: request.method, headers }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    init.body = request.body
  }

  const response =
    request.method === 'GET' || request.method === 'HEAD'
      ? yield* fetchWithRetry(targetUrl.toString(), init)
      : yield* netFetch(targetUrl.toString(), init)
  return withContentSecurityPolicy(response, csp)
})

const resolveAssetFile = Effect.fn('desktop.protocol.resolveAssetFile')(function* (
  root: string,
  candidate: string,
  accept: string | null,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const stat = yield* fs.stat(candidate).pipe(Effect.orElseSucceed(() => null))
  if (stat?.type === 'File') return candidate
  const wantsHtml = accept?.includes('text/html') ?? false
  if (path.extname(candidate) !== '' && !wantsHtml) return null
  return path.join(root, 'index.html')
})

const serveBundledAsset = Effect.fn('desktop.protocol.serveBundledAsset')(function* (
  request: Request,
  assetDirectory: string,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const url = new URL(request.url)
  if (url.host !== DESKTOP_HOST) return new Response(null, { status: 404 })
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405 })
  }
  const pathname = Option.getOrNull(Option.liftThrowable(decodeURIComponent)(url.pathname))
  if (pathname === null || pathname.includes('\0')) return new Response(null, { status: 400 })

  const root = path.resolve(assetDirectory)
  const candidate = path.resolve(root, `.${pathname}`)
  if (candidate !== root && !candidate.startsWith(root + path.sep)) {
    return new Response(null, { status: 404 })
  }

  const filePath = yield* resolveAssetFile(root, candidate, request.headers.get('accept'))
  if (filePath === null) return new Response(null, { status: 404 })

  const contents = yield* fs.readFile(filePath).pipe(Effect.orElseSucceed(() => null))
  if (contents === null) return new Response(null, { status: 404 })
  const ext = path.extname(filePath).toLowerCase()
  return new Response(request.method === 'HEAD' ? null : new Uint8Array(contents), {
    headers: {
      'content-type': MIME_TYPES.get(ext) ?? 'application/octet-stream',
    },
  })
})

export class ElectronProtocol extends Context.Service<
  ElectronProtocol,
  {
    readonly registerDesktopProtocol: (
      input: DesktopProtocolRegistrationInput,
    ) => Effect.Effect<void, ElectronProtocolRegistrationError, Scope.Scope>
  }
>()('@blob-1/desktop/electron/ElectronProtocol') {
  static readonly layer = Layer.effect(
    ElectronProtocol,
    Effect.gen(function* () {
      const registered = yield* Ref.make(false)
      const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>()
      const runPromise = Effect.runPromiseWith(context)

      const registerDesktopProtocol = Effect.fn('desktop.electron.protocol.register')(function* (
        input: DesktopProtocolRegistrationInput,
      ) {
        if (yield* Ref.get(registered)) return
        const csp = makeDesktopContentSecurityPolicy(input)

        yield* Effect.acquireRelease(
          Effect.try({
            try: () => {
              Electron.protocol.handle(input.scheme, async request => {
                if ('assetDirectory' in input) {
                  return withContentSecurityPolicy(
                    await runPromise(
                      Ref.get(input.assetDirectory).pipe(
                        Effect.flatMap(dir => serveBundledAsset(request, dir)),
                      ),
                    ),
                    csp,
                  )
                }
                return runPromise(
                  proxyDevRequest(request, input.targetOrigin, csp).pipe(
                    Effect.catchTag('ElectronProtocolFetchError', error => Effect.die(error.cause)),
                  ),
                )
              })
            },
            catch: cause => new ElectronProtocolRegistrationError({ scheme: input.scheme, cause }),
          }).pipe(Effect.andThen(Ref.set(registered, true))),
          () =>
            Effect.sync(() => {
              Electron.protocol.unhandle(input.scheme)
            }).pipe(Effect.andThen(Ref.set(registered, false))),
        )
      })

      return ElectronProtocol.of({ registerDesktopProtocol })
    }),
  )
}
