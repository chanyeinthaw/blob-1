import type { AuthState } from '@blob-1/contracts'
import { Context, Effect, Layer, Option, Schema } from 'effect'

import { getDesktopBridge, serverUrl } from './serverUrl.ts'

export class AuthFailure extends Schema.TaggedError<AuthFailure>()('AuthFailure', {
  message: Schema.String,
}) {}

export class SessionError extends Schema.TaggedError<SessionError>()('SessionError', {}) {}

const SessionReply = Schema.Struct({
  state: Schema.Literals(['setup', 'locked', 'unauthenticated', 'authenticated']),
})
const decodeSessionReply = Schema.decodeUnknownOption(SessionReply)

const TokenReply = Schema.Struct({
  token: Schema.String,
})
const decodeTokenReply = Schema.decodeUnknownOption(TokenReply)

const ErrorBody = Schema.Struct({ error: Schema.String })
const decodeErrorBody = Schema.decodeUnknownOption(ErrorBody)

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

const fetchEffect = (path: string, init: RequestInit = {}) =>
  Effect.tryPromise({
    try: signal => fetch(serverUrl(path), { ...init, signal }),
    catch: () => new SessionError(),
  })

const persistDesktopToken = (response: Response) => {
  const bridge = getDesktopBridge()
  if (!bridge) return Effect.void
  return Effect.tryPromise({
    try: () => response.json(),
    catch: () => new SessionError(),
  }).pipe(
    Effect.flatMap(body =>
      Option.match(decodeTokenReply(body), {
        onNone: () => Effect.void,
        onSome: ({ token }) =>
          Effect.tryPromise({
            try: () => bridge.saveToken(token),
            catch: () => new SessionError(),
          }),
      }),
    ),
  )
}

const clearDesktopToken = () => {
  const bridge = getDesktopBridge()
  if (!bridge) return Effect.void
  return Effect.tryPromise({
    try: () => bridge.saveToken(null),
    catch: () => new SessionError(),
  })
}

const readError = (response: Response, fallback: string) =>
  Effect.tryPromise({ try: () => response.json(), catch: () => new SessionError() }).pipe(
    Effect.map(body =>
      Option.match(decodeErrorBody(body), {
        onNone: () => fallback,
        onSome: ({ error }) => error,
      }),
    ),
    Effect.orElseSucceed(() => fallback),
    Effect.flatMap(message => Effect.fail(new AuthFailure({ message }))),
  )

export const sessionLive: Layer.Layer<Session> = Layer.succeed(
  Session,
  Session.of({
    state: fetchEffect('/api/session').pipe(
      Effect.flatMap(response => {
        if (!response.ok) return Effect.fail(new SessionError())
        return Effect.tryPromise({
          try: () => response.json(),
          catch: () => new SessionError(),
        })
      }),
      Effect.flatMap(body =>
        Option.match(decodeSessionReply(body), {
          onNone: () => Effect.fail(new SessionError()),
          onSome: ({ state }) => Effect.succeed(state),
        }),
      ),
    ),
    setup: (password, appKey) =>
      fetchEffect('/api/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password, appKey }),
      }).pipe(
        Effect.flatMap((response): Effect.Effect<void, AuthFailure | SessionError> =>
          response.ok ? persistDesktopToken(response) : readError(response, 'Setup failed.'),
        ),
      ),
    unlock: appKey =>
      fetchEffect('/api/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appKey }),
      }).pipe(
        Effect.flatMap((response): Effect.Effect<AuthState, AuthFailure | SessionError> => {
          if (!response.ok) return readError(response, 'Wrong encryption key.')
          return Effect.tryPromise({
            try: () => response.json(),
            catch: () => new SessionError(),
          }).pipe(
            Effect.map(body =>
              Option.match(decodeSessionReply(body), {
                onNone: (): AuthState => 'unauthenticated',
                onSome: ({ state }) => state,
              }),
            ),
          )
        }),
      ),
    signIn: password =>
      fetchEffect('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      }).pipe(
        Effect.flatMap((response): Effect.Effect<void, AuthFailure | SessionError> =>
          response.ok
            ? persistDesktopToken(response)
            : readError(response, 'Wrong password. Try again.'),
        ),
      ),
    signOut: fetchEffect('/api/logout', { method: 'POST' }).pipe(
      Effect.flatMap(response =>
        response.ok ? clearDesktopToken() : Effect.fail(new SessionError()),
      ),
    ),
  }),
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
