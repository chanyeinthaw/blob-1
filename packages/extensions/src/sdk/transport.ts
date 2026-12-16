import { Cause, Config, Effect, Queue, Redacted, Schema, Stream } from 'effect'
import { Socket } from 'effect/socket'
import * as NodeWorkerThreads from 'node:worker_threads'
import { extensionError, type ExtensionError } from './schema.ts'

export interface Channel {
  readonly kind: 'thread' | 'websocket'
  readonly send: (frame: Schema.JsonObject) => Effect.Effect<void, ExtensionError>
  readonly frames: Stream.Stream<Schema.JsonObject, ExtensionError>
  readonly close: Effect.Effect<void>
}

const isFrame = Schema.is(Schema.JsonObject)
const jsonFrame = Schema.fromJsonString(Schema.JsonObject)
const decodeFrame = Schema.decodeUnknownEffect(jsonFrame)
const encodeFrame = Schema.encodeEffect(jsonFrame)
const utf8 = new TextDecoder()

export const isThreadEnvironment = () => NodeWorkerThreads.parentPort !== null

export const openThreadChannel = Effect.fn('ExtensionSdk.openThreadChannel')(function* () {
  const port = NodeWorkerThreads.parentPort
  if (!port) return yield* extensionError('Worker thread parentPort is unavailable')
  const queue = yield* Queue.unbounded<Schema.JsonObject, ExtensionError | Cause.Done>()
  const onMessage = (value: Schema.Json) => {
    if (isFrame(value)) Queue.offerUnsafe(queue, value)
    else Queue.failCauseUnsafe(queue, Cause.fail(extensionError('Invalid extension frame')))
  }
  const onClose = () => {
    Queue.endUnsafe(queue)
  }
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      port.on('message', onMessage)
      port.on('close', onClose)
    }),
    () =>
      Effect.sync(() => {
        port.off('message', onMessage)
        port.off('close', onClose)
        Queue.endUnsafe(queue)
      }),
  )
  return {
    kind: 'thread',
    frames: Stream.fromQueue(queue),
    send: (frame: Schema.JsonObject) =>
      Effect.try({
        try: () => port.postMessage(frame),
        catch: e => extensionError(String(e)),
      }),
    close: Queue.end(queue).pipe(Effect.asVoid),
  } satisfies Channel
})

export const openWebSocketChannel = Effect.fn('ExtensionSdk.openWebSocketChannel')(function* () {
  const url = yield* Config.String('BLOB_EXTENSION_URL').pipe(
    Effect.mapError(e => extensionError('Missing BLOB_EXTENSION_URL: ' + e.message)),
  )
  const token = yield* Config.Redacted('BLOB_EXTENSION_TOKEN').pipe(
    Effect.mapError(e => extensionError('Missing BLOB_EXTENSION_TOKEN: ' + e.message)),
  )
  const socket = yield* Socket.makeWebSocket(url, {
    headers: { Authorization: 'Bearer ' + Redacted.value(token) },
  }).pipe(
    Effect.provideService(
      Socket.WebSocketConstructor,
      (target, options) =>
        // SAFETY: Bun and Node accept client options with handshake headers; the DOM typings only list protocols.
        new WebSocket(target, options as string[] | undefined),
    ),
  )
  const pull = yield* Socket.readerBytes(socket)
  const writer = yield* socket.writer
  return {
    kind: 'websocket',
    send: (frame: Schema.JsonObject) =>
      encodeFrame(frame).pipe(
        Effect.flatMap(writer.write),
        Effect.mapError(e => extensionError(e.message)),
      ),
    close: writer.write(new Socket.CloseEvent()).pipe(Effect.ignore),
    frames: Stream.fromPull(Effect.succeed(pull)).pipe(
      Stream.mapEffect(chunk => decodeFrame(utf8.decode(chunk))),
      Stream.mapError(e => extensionError(e.message)),
    ),
  } satisfies Channel
})

export const openChannel = Effect.fn('ExtensionSdk.openChannel')(function* () {
  if (isThreadEnvironment()) return yield* openThreadChannel()
  return yield* openWebSocketChannel()
})
