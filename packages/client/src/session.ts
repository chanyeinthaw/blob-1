import { type AuthState, PROTOCOL } from '@blob-1/contracts'
import { Context, Effect, Layer, Schema } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'

import { getDesktopBridge, serverUrl } from './serverUrl.ts'

export class AuthFailure extends Schema.TaggedError<AuthFailure>()('AuthFailure', {
  message: Schema.String,
}) {}

export class SessionError extends Schema.TaggedError<SessionError>()('SessionError', {}) {}

const SessionReply = Schema.Struct({
  state: Schema.Literals(['setup', 'locked', 'unauthenticated', 'authenticated']),
  protocol: Schema.optional(Schema.Int),
})

const RELOADED_KEY = 'blob1.reloadedFor'

/**
 * Loads the page again when it is from another version than the server, which then sends the matching one. Once per
 * version, in case something between them keeps an old copy.
 */
export function agreeOn(protocol: number | undefined) {
  if (protocol === undefined || protocol === PROTOCOL) return
  if (sessionStorage.getItem(RELOADED_KEY) === String(protocol)) return
  sessionStorage.setItem(RELOADED_KEY, String(protocol))
  location.reload()
}

const TokenReply = Schema.Struct({
  token: Schema.String,
})

const ErrorBody = Schema.Struct({ error: Schema.String })

export interface SessionService {
  readonly state: Effect.Effect<AuthState, SessionError>
  readonly setup: (
    password: string,
    appKey: string,
  ) => Effect.Effect<void, AuthFailure | SessionError>
  readonly unlock: (appKey: string) => Effect.Effect<AuthState, AuthFailure | SessionError>
  readonly signIn: (password: string) => Effect.Effect<void, AuthFailure | SessionError>
  readonly signOut: Effect.Effect<void, SessionError>
}

export class Session extends Context.Service<Session, SessionService>()('@blob-1/client/session') {}

const persistDesktopToken = Effect.fnUntraced(function* (
  response: HttpClientResponse.HttpClientResponse,
) {
  const bridge = getDesktopBridge()
  if (!bridge) return
  const decoded = yield* HttpClientResponse.schemaBodyJson(TokenReply)(response).pipe(Effect.option)
  if (decoded._tag === 'Some') {
    yield* Effect.tryPromise({
      try: () => bridge.saveToken(decoded.value.token),
      catch: () => new SessionError(),
    })
  }
})

const clearDesktopToken = Effect.fnUntraced(function* () {
  const bridge = getDesktopBridge()
  if (!bridge) return
  yield* Effect.tryPromise({
    try: () => bridge.saveToken(null),
    catch: () => new SessionError(),
  })
})

const readError = Effect.fnUntraced(function* (
  response: HttpClientResponse.HttpClientResponse,
  fallback: string,
) {
  const decoded = yield* HttpClientResponse.schemaBodyJson(ErrorBody)(response).pipe(Effect.option)
  const message = decoded._tag === 'Some' ? decoded.value.error : fallback
  return yield* new AuthFailure({ message })
})

const isOkStatus = (status: number): boolean => status >= 200 && status < 300

const makeSessionLive = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient

  const execute = (request: HttpClientRequest.HttpClientRequest) =>
    http.execute(request).pipe(
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.mapError(() => new SessionError()),
    )

  const state: Effect.Effect<AuthState, SessionError> = Effect.gen(function* () {
    const response = yield* execute(HttpClientRequest.get(serverUrl('/api/session')))
    if (!isOkStatus(response.status)) return yield* new SessionError()
    const body = yield* HttpClientResponse.schemaBodyJson(SessionReply)(response).pipe(
      Effect.mapError(() => new SessionError()),
    )
    agreeOn(body.protocol)
    return body.state
  })

  const setup = Effect.fn('Session.setup')(function* (password: string, appKey: string) {
    const response = yield* execute(
      HttpClientRequest.post(serverUrl('/api/setup')).pipe(
        HttpClientRequest.bodyJsonUnsafe({ password, appKey }),
      ),
    )
    if (!isOkStatus(response.status)) return yield* readError(response, 'Setup failed.')
    yield* persistDesktopToken(response)
  })

  const unlock = Effect.fn('Session.unlock')(function* (appKey: string) {
    const response = yield* execute(
      HttpClientRequest.post(serverUrl('/api/unlock')).pipe(
        HttpClientRequest.bodyJsonUnsafe({ appKey }),
      ),
    )
    if (!isOkStatus(response.status)) return yield* readError(response, 'Wrong encryption key.')
    const decoded = yield* HttpClientResponse.schemaBodyJson(SessionReply)(response).pipe(
      Effect.option,
    )
    return decoded._tag === 'Some' ? decoded.value.state : ('unauthenticated' as const)
  })

  const signIn = Effect.fn('Session.signIn')(function* (password: string) {
    const response = yield* execute(
      HttpClientRequest.post(serverUrl('/api/login')).pipe(
        HttpClientRequest.bodyJsonUnsafe({ password }),
      ),
    )
    if (!isOkStatus(response.status))
      return yield* readError(response, 'Wrong password. Try again.')
    yield* persistDesktopToken(response)
  })

  const signOut: Effect.Effect<void, SessionError> = Effect.gen(function* () {
    const response = yield* execute(HttpClientRequest.post(serverUrl('/api/logout')))
    if (!isOkStatus(response.status)) return yield* new SessionError()
    yield* clearDesktopToken()
  })

  return Session.of({ state, setup, unlock, signIn, signOut })
})

export const sessionLive: Layer.Layer<Session> = Layer.effect(Session, makeSessionLive).pipe(
  Layer.provide(FetchHttpClient.layer),
)

const MOCK_KEY = 'blob1.mockSession'

export const sessionMock: Layer.Layer<Session> = Layer.succeed(
  Session,
  Session.of({
    state: Effect.sync(() =>
      sessionStorage.getItem(MOCK_KEY) === '1' ? 'authenticated' : 'unauthenticated',
    ),
    setup: () => Effect.sync(() => sessionStorage.setItem(MOCK_KEY, '1')),
    unlock: () => Effect.succeed('unauthenticated' as const),
    signIn: password =>
      password === 'blob'
        ? Effect.sync(() => sessionStorage.setItem(MOCK_KEY, '1'))
        : Effect.fail(new AuthFailure({ message: 'Wrong password. Try again.' })),
    signOut: Effect.sync(() => sessionStorage.removeItem(MOCK_KEY)),
  }),
)
