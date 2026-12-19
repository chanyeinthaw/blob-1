import { makeRegistry } from '@blob-1/messenger/registry'
import { call, notifyHome } from '../runtime/calls.ts'
import { Deferred, Effect, Schema, Stream } from 'effect'
import { ExtensionStore, type ExtensionRow } from '@blob-1/storage/extensions'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'
import { Socket } from 'effect/socket'
import { Settings, changed, now, problem, type Problem } from '@blob-1/shared'
import { bytes, json, stringList, text } from '@blob-1/shared/encoding'
import { sha } from '@blob-1/shared/crypto'
import { functionRouter } from '../capabilities/functions.ts'
import { receive, type Peer } from '../runtime/dispatcher.ts'
import { extensionLogs } from '../runtime/logs.ts'

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.JsonObject))
interface Connection extends Pick<Peer, 'send' | 'close'> {
  frames: Stream.Stream<Schema.JsonObject, Problem>
}

export const connections = Effect.gen(function* () {
  const settings = yield* Settings
  const db = yield* ExtensionStore
  const transport = yield* Effect.context<Effect.Services<ReturnType<typeof call>>>()
  const peers = new Map<string, Peer>()
  const logs = yield* extensionLogs
  const functions = functionRouter(peers)
  const registry = yield* makeRegistry((message, body, mention, files) =>
    notifyHome(peers, message, body, mention, files),
  )
  const close = Effect.fn('Extension.close')(function* (id: string) {
    const peer = peers.get(id)
    if (!peer) return
    peers.delete(id)
    registry.disconnect(id)
    for (const pending of peer.pending.values())
      yield* Deferred.fail(pending, problem('Extension disconnected'))
    yield* peer.close
    if (peer.functions.length) yield* changed('functions')
    yield* changed('extensions')
  })
  const session = Effect.fn('Extension.session')(function* (
    extension: ExtensionRow,
    channel: Connection,
  ) {
    const id = extension.id
    yield* logs.open(id)
    yield* close(id)
    const peer: Peer = {
      id,
      send: channel.send,
      close: channel.close,
      pending: new Map(),
      tools: [],
      prompts: [],
      functions: [],
      declared: [],
      messenger: p =>
        registry.handle(
          id,
          frame =>
            call(peer, frame, 30).pipe(
              Effect.provideContext(transport),
              Effect.mapError(e => problem(e.message)),
            ),
          p,
        ),
      home: false,
      eventTimes: [],
      log: line => logs.write(id, line),
    }
    peers.set(id, peer)
    yield* Effect.addFinalizer(() => (peers.get(id) === peer ? close(id) : Effect.void))
    yield* db.seen(yield* now, id)
    yield* peer.send({
      type: 'welcome',
      public_url: settings.publicUrl,
      workspace: extension.kind === 'thread' ? settings.workspace : null,
      extension_id: id,
      name: extension.name,
      kind: extension.kind,
      http_enabled: !!extension.http_enabled,
      allowed_secrets: yield* stringList(extension.allowed_secrets),
    })
    yield* changed('extensions')
    yield* channel.frames.pipe(
      Stream.runForEach(frame =>
        Effect.gen(function* () {
          if (peers.get(id) !== peer) return
          if (
            frame.type === 'llm.generate' ||
            frame.type === 'llm.decide' ||
            frame.type === 'functions.call'
          )
            yield* receive(peer, frame, functions).pipe(Effect.forkScoped)
          else yield* receive(peer, frame, functions)
        }),
      ),
    )
  }, Effect.scoped)
  const connect = Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest
    const key = req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1]
    if (!key) return HttpServerResponse.empty({ status: 401 })
    const [extension] = yield* db.byToken(yield* sha(bytes(key)))
    if (!extension) return HttpServerResponse.empty({ status: 401 })
    const socket = yield* req.upgrade
    const pull = yield* Socket.readerBytes(socket)
    const writer = yield* socket.writer
    yield* session(extension, {
      send: frame =>
        json(frame).pipe(
          Effect.flatMap(writer.write),
          Effect.mapError(e => problem(e.message)),
        ),
      close: writer.write(new Socket.CloseEvent()).pipe(Effect.ignore),
      frames: Stream.fromPull(Effect.succeed(pull)).pipe(
        Stream.mapEffect(chunk => decode(text(chunk))),
        Stream.mapError(e => problem(e.message)),
      ),
    })
    return HttpServerResponse.empty()
  }).pipe(Effect.scoped)
  return { registry, peers, session, close, connect, functions, logs }
})
