import { MiniAppHost } from '@blob-1/workspace'
import { loadMiniApp } from '@blob-1/extensions'
import { problem, Changes, Settings, ok } from '@blob-1/shared'
import { fileRoute } from '@blob-1/messenger/files'
import { imageRoute } from '@blob-1/messenger/images'
import { Presence } from '@blob-1/messenger/presence'
import { dashboardFile } from '../assets.ts'
import type { RequestType } from '@blob-1/contracts'
import { snapshot } from '@blob-1/backup/snapshot'
import { runtime } from '../runtime.ts'
import { beginLogin, finishLogin } from '@blob-1/mcp/oauth'
import { Config, FileSystem, Effect, Scope, Path, Schema, Stream } from 'effect'
import {
  HttpServerRequest as Request,
  HttpServerResponse as Response,
  HttpServer,
} from 'effect/http'
import { Socket } from 'effect/socket'
import { Vault } from '@blob-1/secrets/vault'
import { decodeMessage } from './rpc.ts'
import { json, text } from '@blob-1/shared/encoding'
import { secretPage } from '@blob-1/secrets'
import * as NodeZlib from 'node:zlib'

const setupBody = Request.schemaBodyJson(
  Schema.Struct({ password: Schema.String, appKey: Schema.String }),
)
const unlockBody = Request.schemaBodyJson(Schema.Struct({ appKey: Schema.String }))
const loginBody = Request.schemaBodyJson(Schema.Struct({ password: Schema.String }))
const contentTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript'],
  ['.css', 'text/css'],
  ['.svg', 'image/svg+xml'],
  ['.json', 'application/json; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.webmanifest', 'application/manifest+json'],
  ['.png', 'image/png'],
  ['.woff2', 'font/woff2'],
  ['.ico', 'image/x-icon'],
])
const compressible = new Set(['.html', '.js', '.css', '.svg', '.json'])
const compressed = new Map<string, Uint8Array>()
const compress = (key: string, content: Uint8Array, encoding: 'br' | 'gzip') => {
  const cached = compressed.get(key)
  if (cached) return cached
  const body = encoding === 'br' ? NodeZlib.brotliCompressSync(content) : NodeZlib.gzipSync(content)
  compressed.set(key, body)
  return body
}
const acceptedEncoding = (accept: string) =>
  /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null
const staticFile = Effect.fn('assets')(function* (url: string) {
  const path = yield* Path.Path
  const accept = (yield* Request.HttpServerRequest).headers['accept-encoding'] ?? ''
  const name = path.extname(url) ? url.slice(1) : 'index.html'
  const content = yield* dashboardFile(name)
  if (!content) return Response.empty({ status: 404 })
  const extension = path.extname(name)
  const encoding = compressible.has(extension) ? acceptedEncoding(accept) : null
  const caching = {
    'cache-control': name.startsWith('assets/')
      ? 'public, max-age=31536000, immutable'
      : 'no-cache',
    vary: 'accept-encoding',
  }
  const body = encoding
    ? yield* Effect.sync(() => compress(name + ':' + encoding, content, encoding))
    : content
  return Response.uint8Array(body, {
    contentType: contentTypes.get(extension) ?? 'application/octet-stream',
    headers: encoding ? { ...caching, 'content-encoding': encoding } : caching,
  })
})
const DESKTOP_ORIGINS = new Set(['blob1://app', 'blob1-dev://app'])
const bearerToken = (header: string | undefined) => {
  if (!header) return ''
  return /^Bearer\s+(\S+)$/i.exec(header.trim())?.[1] ?? ''
}
const withDesktopCors = (origin: string | undefined, res: Response.HttpServerResponse) =>
  origin && DESKTOP_ORIGINS.has(origin)
    ? Response.setHeaders(res, {
        'access-control-allow-origin': origin,
        'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'access-control-allow-headers': 'authorization, content-type, b3, traceparent, tracestate',
        vary: 'origin',
      })
    : res
const auth = Effect.fn('auth')(function* (route: string, session: string) {
  const vault = yield* Vault
  const secure = (yield* Settings).publicUrl?.startsWith('https:') ?? false
  const cookie = (value: string) =>
    Response.setCookieUnsafe('blob_session', value, {
      httpOnly: true,
      sameSite: 'lax',
      secure,
      path: '/',
      maxAge: value ? '30 days' : '0 seconds',
    })
  const login = Effect.fn('login')(function* (pass: string) {
    const key = yield* vault.login(pass)
    return Response.jsonUnsafe({ ...ok, state: 'authenticated', token: key }).pipe(cookie(key))
  })
  switch (route) {
    case 'GET /api/session': {
      const state = yield* vault.state(session)
      const res = Response.jsonUnsafe({ state, authenticated: state === 'authenticated' })
      return state === 'authenticated' ? cookie(session)(res) : res
    }
    case 'POST /api/setup': {
      const p = yield* setupBody
      yield* vault.unlock(p.appKey, p.password)
      return yield* login(p.password)
    }
    case 'POST /api/unlock': {
      const p = yield* unlockBody
      yield* vault.unlock(p.appKey)
      return Response.jsonUnsafe({ ...ok, state: yield* vault.state(session) })
    }
    case 'POST /api/login':
      return yield* login((yield* loginBody).password)
    case 'POST /api/logout': {
      yield* vault.logout(session)
      return cookie('')(Response.jsonUnsafe(ok))
    }
  }
})
const dashboard = Effect.gen(function* () {
  const rt = yield* runtime
  const routes = rt.routes
  type Route = (typeof routes)[number]
  const handlers = new Map<string, Route[1]>(
    routes satisfies RequestType extends Route[0] ? typeof routes : never,
  )

  const changes = yield* Changes
  const presence = yield* Presence
  const vault = yield* Vault
  let nextConnectionId = 0
  const ws = Effect.fn('dashboard')(function* (session: string, url: URL) {
    const req = yield* Request.HttpServerRequest
    const socket = yield* req.upgrade
    const writer = yield* socket.writer
    const connectionId = String(++nextConnectionId)
    yield* presence.connect(connectionId)
    yield* Effect.addFinalizer(() => presence.disconnect(connectionId))
    const send = <A>(data: A) => json(data).pipe(Effect.flatMap(writer.write))
    if (url.searchParams.has('changes')) {
      yield* Stream.fromPubSub(changes).pipe(
        Stream.runForEach(topic => send({ type: 'changed', topic })),
        Effect.forkScoped,
      )
    }
    const receive = Effect.fn('receive')(function* (chunk: Uint8Array) {
      const frame = yield* decodeMessage(text(chunk))
      if ('state' in frame) {
        yield* presence.report(connectionId, frame.state)
        return
      }
      const { type, id, payload, params } = frame
      if (type === 'chat.send' || type === 'chat.markRead') {
        yield* presence.touch(connectionId)
      }
      const route = handlers.get(type)
      if (!route) return yield* send({ id, ok: false, error: 'Unknown method ' + type })
      if ((yield* vault.state(session)) !== 'authenticated')
        return yield* writer.write(new Socket.CloseEvent(1008))
      const reply = yield* Effect.gen(function* () {
        const data = yield* route(payload ?? params ?? {})
        return { id, ok: true, payload: data }
      }).pipe(Effect.catch(e => Effect.succeed({ id, ok: false, error: e.message })))
      yield* send(reply)
    })
    yield* Socket.toStream(socket).pipe(
      Stream.mapEffect(receive, { concurrency: 'unbounded', unordered: true }),
      Stream.runDrain,
    )
    return Response.empty()
  }, Effect.scoped)
  return { ws, extension: rt.extension, servers: rt.servers }
})
const mediaRoute = (path: string, url: URL) =>
  path === '/api/images' || path.startsWith('/api/images/')
    ? imageRoute(path)
    : path.startsWith('/api/files/')
      ? fileRoute(path, url)
      : null

const http = Effect.gen(function* () {
  const scope = yield* Scope.Scope
  const ready = yield* Effect.cached(dashboard.pipe(Effect.provideService(Scope.Scope, scope)))
  const vault = yield* Vault
  if (yield* Effect.isSuccess(vault.unlocked)) yield* ready
  const privateRoute = Effect.fn('privateRoute')(function* (url: URL, session: string) {
    const path = url.pathname
    if ((yield* vault.state(session)) !== 'authenticated') return Response.empty({ status: 401 })
    const media = mediaRoute(path, url)
    if (media) return yield* media
    if (path === '/api/backup/download') {
      const body = snapshot((yield* Settings).dataDir)
      const context = yield* Effect.context<Stream.Services<typeof body>>()
      return Response.stream(body.pipe(Stream.provideContext(context)), {
        headers: {
          'content-disposition': 'attachment; filename=blob-1.blob1bak',
          'cache-control': 'no-store',
        },
      })
    }
    if (path === '/api/mcp/login')
      return yield* beginLogin(
        url.searchParams.get('server') ?? '',
        ((yield* Settings).publicUrl ??
          'http://' + (yield* Request.HttpServerRequest).headers.host) + '/api/mcp/callback',
      )
    if (path === '/api/mcp/callback') {
      yield* (yield* ready).servers.reconnect(yield* finishLogin(url.searchParams))
      return Response.redirect('/settings/mcp')
    }
    if (path === '/ws') return yield* (yield* ready).ws(session, url)
    return Response.empty({ status: 404 })
  })
  const dispatch = Effect.fn('dispatch')(function* (
    req: Request.HttpServerRequest,
    url: URL,
    session: string,
  ) {
    const path = url.pathname
    const response = yield* auth(req.method + ' ' + path, session)
    if (response) {
      if (yield* Effect.isSuccess(vault.unlocked)) yield* ready
      return response
    }
    if (path === '/ws/extension' || path.startsWith('/e/')) {
      yield* vault.unlocked
      const { extension } = yield* ready
      return path === '/ws/extension' ? yield* extension.connect : yield* extension.proxy(url)
    }
    if (/^\/(secret|reveal)\//.test(path))
      return yield* secretPage(path.slice(8), path.startsWith('/reveal/'))
    if (path.startsWith('/api/') || path === '/ws') return yield* privateRoute(url, session)
    return yield* staticFile(path)
  })
  const handle = Effect.gen(function* () {
    const req = yield* Request.HttpServerRequest
    const origin = req.headers.origin
    if (req.method === 'OPTIONS' && origin && DESKTOP_ORIGINS.has(origin))
      return withDesktopCors(origin, Response.empty({ status: 204 }))
    const url = new URL(req.url, 'http://localhost')
    const session = bearerToken(req.headers.authorization) || (req.cookies.blob_session ?? '')
    const res = yield* dispatch(req, url, session).pipe(
      Effect.catch(e =>
        Effect.succeed(
          Response.jsonUnsafe(
            { error: e.message },
            { status: e._tag === 'Problem' ? e.status : 400 },
          ),
        ),
      ),
    )
    return withDesktopCors(origin, res)
  })
  yield* HttpServer.serveEffect(handle)
  yield* HttpServer.logAddress
  const readyFile = yield* Config.String('BLOB_1_READY_FILE').pipe(Config.withDefault(''))
  if (readyFile) yield* (yield* FileSystem.FileSystem).writeFileString(readyFile, 'ready\n')
  return yield* Effect.never
})

export const serve = Effect.gen(function* () {
  const services = yield* Effect.context<Effect.Services<ReturnType<typeof loadMiniApp>>>()
  const load = (id: Parameters<typeof loadMiniApp>[0]) =>
    loadMiniApp(id).pipe(
      Effect.provideContext(services),
      Effect.mapError(e => problem(e.message)),
    )
  return yield* http.pipe(Effect.provideService(MiniAppHost, { load }))
})
