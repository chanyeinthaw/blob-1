import { Effect, Schema } from 'effect'

import { makeUpdateError, type UpdateError } from './layout.ts'

export const LauncherRequest = Schema.Union([
  Schema.Struct({
    type: Schema.Literal('apply-update'),
    targetVersion: Schema.String,
    allowDowngrade: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal('status'),
  }),
])

export type LauncherRequest = typeof LauncherRequest.Type

export interface LauncherReply {
  readonly status: string
  readonly reason?: string
  readonly activeVersion?: string
  readonly runningVersion?: string
  readonly unlocked?: boolean
  readonly update?: unknown
  readonly [key: string]: unknown
}

const LauncherRequestJson = Schema.fromJsonString(LauncherRequest)

export const parseLauncherRequest = Effect.fnUntraced(function* (
  line: string,
): Effect.fn.Return<LauncherRequest | undefined, never> {
  return yield* Schema.decodeEffect(LauncherRequestJson)(line.trim()).pipe(
    Effect.orElseSucceed(() => undefined),
  )
})

export const serializeLauncherRequest = (request: LauncherRequest) => JSON.stringify(request)

const parseReply = (text: string): LauncherReply | undefined => {
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  try {
    const parsed = JSON.parse(trimmed.split('\n')[0] ?? '')
    if (typeof parsed !== 'object' || parsed === null) return undefined
    if (typeof parsed.status !== 'string') return undefined
    return parsed as LauncherReply
  } catch {
    return undefined
  }
}

const exchange = (path: string, payload: string): Promise<string> =>
  new Promise((resolvePromise, rejectPromise) => {
    let settled = false
    let buffer = ''
    const fail = (error: Error) => {
      if (settled) return
      settled = true
      rejectPromise(error)
    }
    void Bun.connect({
      unix: path,
      socket: {
        data(_socket, data) {
          buffer += new TextDecoder().decode(data)
          if (!buffer.includes('\n') || settled) return
          settled = true
          resolvePromise(buffer)
        },
        error(_socket, error) {
          fail(error instanceof Error ? error : new Error(String(error)))
        },
        connectError(_socket, error) {
          fail(error instanceof Error ? error : new Error(String(error)))
        },
        open(socket) {
          socket.write(`${payload}\n`)
          socket.flush()
        },
      },
    }).catch((error: unknown) => {
      fail(error instanceof Error ? error : new Error(String(error)))
    })
  })

export const requestLauncher = Effect.fnUntraced(function* (
  socketPath: string,
  request: LauncherRequest,
  timeoutMs = 120_000,
): Effect.fn.Return<LauncherReply | undefined, UpdateError> {
  const payload = serializeLauncherRequest(request)
  const outcome = yield* Effect.tryPromise({
    try: () => exchange(socketPath, payload),
    catch: error =>
      makeUpdateError(
        `launcher socket: ${error instanceof Error ? error.message : String(error)}`,
        'control',
      ),
  }).pipe(
    Effect.timeoutOrElse({
      duration: timeoutMs,
      orElse: () =>
        Effect.fail(makeUpdateError('timed out waiting for the launcher reply', 'control')),
    }),
    Effect.catchIf(
      error => /ENOENT|connect|no such file/i.test(error.message),
      () => Effect.undefined,
    ),
  )
  if (outcome === undefined) return undefined
  const reply = parseReply(outcome)
  if (reply === undefined) {
    return yield* makeUpdateError('launcher sent a malformed reply', 'control')
  }
  return reply
})
