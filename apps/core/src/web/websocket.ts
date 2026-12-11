import { Access, sessionCookie } from '../access/Access.ts'
import { Effect } from 'effect'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'
import type { WebApiService } from './api/types.ts'
import { upgradeWebSocket } from './upgrade.ts'

const defaultPort = (protocol: string) => {
  if (protocol === 'http:') return 80
  if (protocol === 'https:') return 443
  return undefined
}

const portOf = (url: URL) => {
  if (url.port !== '') return Number(url.port)
  return defaultPort(url.protocol)
}

export const originOk = (
  originHeader: string | undefined,
  hostHeader: string | undefined,
  publicUrl: URL | undefined,
) => {
  if (originHeader === undefined) return false
  let origin: URL
  try {
    origin = new URL(originHeader)
  } catch {
    return false
  }
  if (origin.pathname !== '/' && origin.pathname !== '') return false
  if (origin.search !== '' || origin.hash !== '') return false
  if (publicUrl !== undefined) {
    return (
      origin.protocol === publicUrl.protocol &&
      origin.hostname === publicUrl.hostname &&
      portOf(origin) === portOf(publicUrl)
    )
  }
  return (origin.protocol === 'http:' || origin.protocol === 'https:') && origin.host === hostHeader
}

const response = (status: number) => HttpServerResponse.empty({ status })

export const webSocketRoute = (publicUrl: URL | undefined, api: WebApiService) =>
  HttpRouter.route(
    'GET',
    '/ws',
    Effect.gen(function* () {
      const access = yield* Access
      const request = yield* HttpServerRequest.HttpServerRequest
      const cookieHeader = request.headers.cookie
      const session = yield* access.authenticate(cookieHeader)
      if (session === undefined) return response(401)
      const allowed = originOk(request.headers.origin, request.headers.host, publicUrl)
      if (!allowed) return response(403)

      const upgraded = yield* upgradeWebSocket({
        'set-cookie': sessionCookie(session.token, publicUrl?.protocol === 'https:'),
      }).pipe(
        Effect.catchTags({
          WebSocketUpgradeError: () => Effect.undefined,
        }),
      )
      if (upgraded === undefined) return response(400)

      yield* api.accept({ upgraded, cookieHeader })
      return response(101)
    }).pipe(
      Effect.catchTags({
        AccessError: () => Effect.succeed(response(500)),
      }),
    ),
  )
