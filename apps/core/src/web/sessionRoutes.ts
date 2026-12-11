import { Effect, Schema } from 'effect'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'

import { Access, clearSessionCookie, sessionCookie } from '../access/Access.ts'
import { createRateLimiter } from '../access/rateLimit.ts'
import { proxyHttp } from './proxy.ts'

const SIGNIN_LIMIT = 10
const SIGNIN_WINDOW_MS = 60_000

const LoginBody = Schema.Struct({ password: Schema.String })
const decodeLoginBody = Schema.decodeUnknownEffect(LoginBody)

const jsonError = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status })

const empty = (status: number, cookie?: string) => {
  if (cookie === undefined) return HttpServerResponse.empty({ status })
  return HttpServerResponse.empty({ status, headers: { 'set-cookie': cookie } })
}

const attemptKey = (request: HttpServerRequest.HttpServerRequest) =>
  `sign-in:${request.remoteAddress._tag === 'Some' ? request.remoteAddress.value : 'unknown'}`

export const sessionRoutes = (publicUrl: URL | undefined, shouldProxy?: Effect.Effect<boolean>) => {
  const limiter = createRateLimiter(SIGNIN_LIMIT, SIGNIN_WINDOW_MS)
  const secure = publicUrl?.protocol === 'https:'

  return [
    HttpRouter.route(
      'GET',
      '/api/session',
      Effect.gen(function* () {
        if (shouldProxy !== undefined && (yield* shouldProxy)) return yield* proxyHttp
        const access = yield* Access
        const request = yield* HttpServerRequest.HttpServerRequest
        const session = yield* access.authenticate(request.headers.cookie)
        if (session === undefined) return empty(401)
        return empty(204, sessionCookie(session.token, secure))
      }).pipe(
        Effect.catchTags({
          AccessError: () => Effect.succeed(empty(500)),
        }),
      ),
    ),
    HttpRouter.route(
      'POST',
      '/api/login',
      Effect.gen(function* () {
        if (shouldProxy !== undefined && (yield* shouldProxy)) return yield* proxyHttp
        const access = yield* Access
        const request = yield* HttpServerRequest.HttpServerRequest
        if (!(yield* limiter.allow(attemptKey(request)))) return jsonError(429, 'Too many attempts')
        const body = yield* request.json.pipe(Effect.flatMap(decodeLoginBody))
        const signIn = yield* access.signIn(body.password)
        if (signIn.type === 'missing-password') return jsonError(401, 'Setup is required')
        if (signIn.type === 'wrong-password') return jsonError(401, 'Wrong password')
        return empty(204, sessionCookie(signIn.token, secure))
      }).pipe(
        Effect.catchTags({
          AccessError: () => Effect.succeed(empty(500)),
          HttpServerError: () => Effect.succeed(jsonError(400, 'Expected JSON with a password')),
          SchemaError: () => Effect.succeed(jsonError(400, 'Expected JSON with a password')),
        }),
      ),
    ),
    HttpRouter.route(
      'POST',
      '/api/logout',
      Effect.gen(function* () {
        if (shouldProxy !== undefined && (yield* shouldProxy)) return yield* proxyHttp
        const access = yield* Access
        const request = yield* HttpServerRequest.HttpServerRequest
        yield* access.logout(request.headers.cookie)
        return empty(204, clearSessionCookie)
      }).pipe(
        Effect.catchTags({
          AccessError: () => Effect.succeed(empty(500)),
        }),
      ),
    ),
  ]
}
