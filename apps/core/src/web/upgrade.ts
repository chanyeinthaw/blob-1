import { Deferred, Effect, Queue, Schema } from 'effect'
import type { SocketError } from 'effect/socket/Socket'
import { HttpServerRequest } from 'effect/http'

export type WebSocketPayload = string | Uint8Array<ArrayBuffer>

export type WebSocketEvent =
  | { readonly type: 'message'; readonly payload: WebSocketPayload }
  | { readonly type: 'close' }

interface SocketData {
  readonly deferred: Deferred.Deferred<Bun.ServerWebSocket<SocketData>, never>
  buffer: Array<WebSocketPayload>
  bufferedBytes: number
  closeError: SocketError | undefined
  onMessage: () => void
  onClose: (error: SocketError) => void
}

class WebSocketUpgradeError extends Schema.TaggedError<
  WebSocketUpgradeError,
  { readonly brand: unique symbol }
>()('WebSocketUpgradeError', {}) {}

interface BunRequestInternals {
  readonly source: Request
  readonly bunServer: Bun.Server<SocketData>
}

export interface UpgradedWebSocket {
  readonly socket: Bun.ServerWebSocket<SocketData>
  readonly events: Queue.Queue<WebSocketEvent>
}

export const upgradeWebSocket = Effect.fn('upgradeWebSocket')(function* (
  headers: Record<string, string>,
) {
  const request = yield* HttpServerRequest.HttpServerRequest
  const deferred = Deferred.makeUnsafe<Bun.ServerWebSocket<SocketData>>()
  const events = yield* Queue.unbounded<WebSocketEvent>()
  const data: SocketData = {
    deferred,
    buffer: [],
    bufferedBytes: 0,
    closeError: undefined,
    onMessage: () => undefined,
    onClose: () => undefined,
  }
  // SAFETY: BunHttpServer constructs every request with this Bun source/server pair; upgrading requires the platform-native handle so the refreshed session cookie can be included in the 101 response.
  // oxlint-disable-next-line typescript/consistent-type-assertions, anti-slop/no-chained-type-assertions -- the concrete platform request adapter is intentionally hidden by the portable HttpServerRequest interface
  const internals = request as unknown as BunRequestInternals
  const upgraded = internals.bunServer.upgrade(internals.source, { data, headers })
  if (!upgraded) return yield* new WebSocketUpgradeError()
  const socket = yield* Deferred.await(deferred)

  const flush = () => {
    for (const payload of data.buffer.splice(0)) {
      Queue.offerUnsafe(events, { type: 'message', payload })
    }
  }
  data.onMessage = flush
  data.onClose = () => {
    flush()
    Queue.offerUnsafe(events, { type: 'close' })
  }
  flush()
  return { socket, events }
})

export const closeWebSocket = (upgraded: UpgradedWebSocket, code?: number, reason?: string) =>
  Effect.sync(() => upgraded.socket.close(code, reason))

export const sendWebSocket = (upgraded: UpgradedWebSocket, payload: WebSocketPayload) =>
  Effect.sync(() => {
    upgraded.socket.send(payload)
  })
