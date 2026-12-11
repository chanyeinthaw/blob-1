import { Access, sessionCookie } from '../access/Access.ts'
import { Effect, Predicate, Queue } from 'effect'
import {
  HttpClient,
  HttpClientRequest,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from 'effect/http'
import { originOk } from './websocket.ts'
import { upgradeWebSocket, type WebSocketPayload } from './upgrade.ts'

const HOP_BY_HOP = [
  'connection',
  'content-length',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
] as const

const response = (status: number) => HttpServerResponse.empty({ status })

export const proxyHttp = Effect.gen(function* () {
  const client = yield* HttpClient.HttpClient
  const request = yield* HttpServerRequest.HttpServerRequest
  // SAFETY: BunHttpServer stores the original Web Request in the portable request's platform source slot.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- HttpServerRequest exposes its platform source only as object
  const source = request.source as Request
  let outgoing = HttpClientRequest.fromWeb(source).pipe(
    HttpClientRequest.setUrl(`http://localhost${request.url}`),
  )
  for (const header of HOP_BY_HOP) {
    outgoing = HttpClientRequest.removeHeader(outgoing, header)
  }
  const proxied = yield* client.execute(outgoing)
  return HttpServerResponse.fromClientResponse(proxied)
}).pipe(Effect.orElseSucceed(() => response(503)))

const upstreamHeaders = (request: HttpServerRequest.HttpServerRequest) => {
  const headers = new Headers()
  for (const name of [
    'cookie',
    'origin',
    'host',
    'user-agent',
    'x-forwarded-host',
    'x-forwarded-proto',
  ]) {
    const value = request.headers[name]
    if (value !== undefined) headers.set(name, value)
  }
  return headers
}

const connectUpstream = (socketPath: string, request: HttpServerRequest.HttpServerRequest) =>
  Effect.suspend(() => {
    const upstream = new WebSocket(
      `ws+unix://${socketPath}:/ws${new URL(request.originalUrl).search}`,
      {
        // @ts-expect-error bun-types exposes the options overload only when the DOM lib is absent.
        headers: upstreamHeaders(request),
      },
    )
    return Effect.callback<WebSocket | undefined>((resume, signal) => {
      const open = () => resume(Effect.succeed(upstream))
      const fail = () => resume(Effect.undefined)
      upstream.addEventListener('open', open, { once: true })
      upstream.addEventListener('error', fail, { once: true })
      upstream.addEventListener('close', fail, { once: true })
      signal.addEventListener('abort', () => upstream.close(), { once: true })
      return Effect.sync(() => upstream.close())
    }).pipe(
      Effect.timeoutOrElse({
        duration: 5_000,
        orElse: () => Effect.undefined,
      }),
    )
  })

const upstreamPayload = (payload: string | Blob | ArrayBuffer | ArrayBufferView) => {
  if (Predicate.isString(payload)) return payload
  if (payload instanceof Blob) return undefined
  if (payload instanceof ArrayBuffer) return new Uint8Array(payload)
  if (ArrayBuffer.isView(payload)) {
    const bytes = new Uint8Array(payload.byteLength)
    bytes.set(new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength))
    return bytes
  }
  return undefined
}

export const proxyWebSocketRoute = (
  socketPath: string,
  publicUrl: URL | undefined,
  unlocked?: Effect.Effect<boolean>,
) =>
  HttpRouter.route(
    'GET',
    '/ws',
    Effect.gen(function* () {
      if (unlocked !== undefined && !(yield* unlocked)) return response(401)
      const access = yield* Access
      const request = yield* HttpServerRequest.HttpServerRequest
      const session = yield* access.authenticate(request.headers.cookie)
      if (session === undefined) return response(401)
      if (!originOk(request.headers.origin, request.headers.host, publicUrl)) return response(403)

      const upstream = yield* connectUpstream(socketPath, request)
      if (upstream === undefined) return response(503)

      const queued: Array<WebSocketPayload> = []
      let downstreamSend: ((payload: WebSocketPayload) => void) | undefined
      const deliver = (payload: WebSocketPayload) => {
        if (downstreamSend === undefined) queued.push(payload)
        else downstreamSend(payload)
      }
      upstream.addEventListener('message', event => {
        if (event.data instanceof Blob) {
          void event.data.arrayBuffer().then(bytes => deliver(new Uint8Array(bytes)))
          return
        }
        const payload = upstreamPayload(event.data)
        if (payload !== undefined) deliver(payload)
      })

      const upgraded = yield* upgradeWebSocket({
        'set-cookie': sessionCookie(session.token, publicUrl?.protocol === 'https:'),
      }).pipe(
        Effect.catchTags({
          WebSocketUpgradeError: () => Effect.undefined,
        }),
      )
      if (upgraded === undefined) {
        upstream.close()
        return response(400)
      }

      downstreamSend = payload => {
        upgraded.socket.send(payload)
      }
      for (const payload of queued.splice(0)) downstreamSend(payload)
      upstream.addEventListener('close', event => {
        upgraded.socket.close(event.code, event.reason)
      })
      upstream.addEventListener('error', () => {
        upgraded.socket.close(1011)
      })

      yield* Effect.gen(function* () {
        let open = true
        while (open) {
          const event = yield* Queue.take(upgraded.events)
          if (event.type === 'close') {
            upstream.close()
            open = false
            break
          }
          upstream.send(event.payload)
        }
      }).pipe(Effect.ensuring(Effect.sync(() => upstream.close())))
      return response(101)
    }).pipe(
      Effect.catchTags({
        AccessError: () => Effect.succeed(response(500)),
      }),
    ),
  )
