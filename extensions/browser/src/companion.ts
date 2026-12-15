import { BunSocket } from '@effect/platform-bun'
import { Config, Deferred, Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess } from 'effect/process'
import { Socket } from 'effect/socket'
import { Extension, extensionError, type ExtensionError } from '@blob-1/extensions/sdk'

export const Page = Schema.Struct({ title: Schema.String, url: Schema.String })
const Frame = Schema.Union([
  Schema.Struct({ type: Schema.Literal('ready'), version: Schema.String }),
  Schema.Struct({
    type: Schema.Literal('reply'),
    id: Schema.Int,
    ok: Schema.optional(Schema.JsonObject),
    error: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal('frame'),
    tab: Schema.String,
    frame: Schema.Int,
    jpeg: Schema.String,
    width: Schema.Int,
    height: Schema.Int,
  }),
  Schema.Struct({ type: Schema.Literal('tabUpdated'), tab: Schema.String, page: Page }),
  Schema.Struct({ type: Schema.Literal('tabClosed'), tab: Schema.String }),
  Schema.Struct({ type: Schema.Literal('pong') }),
])
export type Notice = Extract<typeof Frame.Type, { tab: string }>
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Frame))
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.JsonObject))
const openSocket = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const data = yield* Config.String('BLOB_EXTENSION_DATA_DIR')
  const executable = yield* Config.String('BLOB_EXECUTABLE')
  const bin =
    (yield* Config.String('BLOB_1_BROWSER').pipe(Config.withDefault(''))) ||
    path.join(path.dirname(executable), 'browser', 'blob-1-browser')
  if (!(yield* fs.exists(bin)))
    return yield* extensionError(
      'Install the browser companion into browser/ beside Blob-1 or set BLOB_1_BROWSER.',
    )
  const temp = yield* fs.makeTempDirectoryScoped()
  const socket = path.join(temp, 'cef.sock')
  const profiles = path.join(data, 'profiles')
  yield* fs.makeDirectory(profiles, { recursive: true, mode: 0o700 })
  const child = yield* ChildProcess.make(bin, ['--socket', socket, '--profiles-dir', profiles], {
    env: { HOME: data, PATH: '/usr/bin:/bin' },
    stdin: 'pipe',
    stdout: 'ignore',
    stderr: 'inherit',
    forceKillAfter: '4 seconds',
  })
  while (!(yield* fs.exists(socket))) {
    if (!(yield* child.isRunning))
      return yield* extensionError('Browser companion exited before opening its socket')
    yield* Effect.sleep('100 millis')
  }
  return yield* BunSocket.makeNet({ path: socket })
}).pipe(Effect.timeout('30 seconds'))

export const connect = Effect.fn('Browser.connect')(function* (
  notice: (event: Notice) => Effect.Effect<void, never, Extension>,
) {
  const socket = yield* openSocket
  const reader = yield* Socket.readerBytes(socket)
  const writer = yield* socket.writer
  const ready = yield* Deferred.make<void, ExtensionError>()
  const stopped = yield* Deferred.make<void>()
  const pending = new Map<number, Deferred.Deferred<Schema.JsonObject, ExtensionError>>()
  let sequence = 0
  const send = Effect.fn('Browser.write')(
    function* (frame: Schema.JsonObject) {
      yield* writer.write((yield* encode(frame)) + '\n')
    },
    Effect.mapError(e => extensionError(e.message)),
  )
  const receive = Effect.fn('Browser.receive')(function* (line: string) {
    if (!line) return
    const frame = yield* decode(line)
    if (frame.type === 'ready') return yield* Deferred.succeed(ready, undefined)
    if (frame.type === 'pong') return
    if (frame.type === 'reply') {
      const item = pending.get(frame.id)
      if (!item) return
      if (frame.ok) yield* Deferred.succeed(item, frame.ok)
      else yield* Deferred.fail(item, extensionError(frame.error ?? 'Invalid browser reply'))
      return
    }
    yield* notice(frame)
    if (frame.type === 'frame')
      yield* send({ type: 'frameAck', tab: frame.tab, frame: frame.frame })
  })
  const shutdown = Effect.gen(function* () {
    const error = extensionError('Browser disconnected')
    yield* Deferred.fail(ready, error)
    yield* Deferred.succeed(stopped, undefined)
    for (const item of pending.values()) yield* Deferred.fail(item, error)
  })
  yield* Stream.fromPull(Effect.succeed(reader)).pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach(receive),
    Effect.ensuring(shutdown),
    Effect.catch(Effect.logError),
    Effect.forkScoped,
  )
  yield* send({ type: 'hello', protocol: 2 })
  yield* Deferred.await(ready).pipe(Effect.timeout('10 seconds'))
  const request = Effect.fn('Browser.request')(function* (operation: Schema.JsonObject) {
    const id = ++sequence
    const item = yield* Deferred.make<Schema.JsonObject, ExtensionError>()
    pending.set(id, item)
    return yield* send({ type: 'request', id, request: operation }).pipe(
      Effect.andThen(Deferred.await(item)),
      Effect.onInterrupt(() => send({ type: 'cancel', id }).pipe(Effect.ignore)),
      Effect.timeoutOrElse({
        duration: '60 seconds',
        orElse: () => Effect.fail(extensionError('Browser request timed out')),
      }),
      Effect.ensuring(
        Effect.sync(() => {
          pending.delete(id)
        }),
      ),
    )
  })
  return { request, stopped: Deferred.await(stopped) }
})
export type Companion = Effect.Success<ReturnType<typeof connect>>
