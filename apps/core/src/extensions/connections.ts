import { Deferred, Effect, Schema, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'
import { Socket } from 'effect/socket'
import { changed, now, problem, type Problem } from '../shared/services.ts'
import { bytes, json, stringList, text } from '../shared/encoding.ts'
import { sha } from '../shared/crypto.ts'
import { functionRouter } from './functions.ts'
import { receive, type Peer } from './protocol.ts'
import type { ExtensionRow } from './store.ts'

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.JsonObject))
interface Connection extends Pick<Peer, 'send' | 'close'> {
  frames: Stream.Stream<Schema.JsonObject, Problem>
}

export const connections = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const peers = new Map<string, Peer>()
  const functions = functionRouter(peers)
  const close = Effect.fn('Extension.close')(function* (id: string) {
    const peer = peers.get(id)
    if (!peer) return
    peers.delete(id)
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
    yield* close(id)
    const peer: Peer = {
      id,
      send: channel.send,
      close: channel.close,
      pending: new Map(),
      tools: [],
      functions: [],
      declared: [],
      home: false,
      wakes: [],
    }
    peers.set(id, peer)
    yield* Effect.addFinalizer(() => (peers.get(id) === peer ? close(id) : Effect.void))
    yield* sql`update extensions set last_seen=${yield* now} where id=${id}`
    yield* peer.send({
      type: 'welcome',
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
    const [extension] =
      yield* sql<ExtensionRow>`select * from extensions where enabled=1 and kind in ('local','remote') and token_hash=${yield* sha(bytes(key))}`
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
  return { peers, session, close, connect, functions }
})
