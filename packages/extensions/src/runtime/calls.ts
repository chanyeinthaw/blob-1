import { HttpResult } from '../protocol/index.ts'
import { ByteSize, Deferred, Effect, Predicate, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import { ExtensionStore } from '@blob-1/storage/extensions'
import { HttpServerRequest, HttpServerResponse, HttpIncomingMessage } from 'effect/http'
import type { Peer } from './dispatcher.ts'
import { bytes, json } from '@blob-1/shared/encoding'
import { problem, type Problem } from '@blob-1/shared'
import { token } from '@blob-1/shared/crypto'

const imageReply = Schema.is(
  Schema.Struct({
    content: Schema.String,
    images: Schema.Array(
      Schema.Struct({
        mime: Schema.Literals(['image/png', 'image/jpeg', 'image/webp']),
        data_base64: Schema.String,
      }),
    ),
  }),
)
const object = Schema.is(Schema.JsonObject)
const httpResult = Schema.decodeUnknownEffect(HttpResult)
export const notifyHome = (
  peers: ReadonlyMap<string, Peer>,
  message: number,
  text: string,
  mention: readonly string[],
  files: readonly { readonly name: string; readonly data_base64: string }[] = [],
) => {
  const base = {
    type: 'home.message',
    message_id: message,
    text,
    mention: [...mention],
  }
  const frame = files.length ? { ...base, files: files.map(file => ({ ...file })) } : base
  return Effect.forEach(
    [...peers.values()].filter(peer => peer.home),
    peer =>
      peer.send(frame).pipe(
        Effect.timeout(files.length ? '10 seconds' : '2 seconds'),
        Effect.catch(() =>
          Effect.logWarning('Home notification failed for ' + peer.id + ' (m' + message + ')'),
        ),
      ),
    { concurrency: 'unbounded', discard: true },
  )
}

export const call = Effect.fn('Extension.call')(function* (
  peer: Peer,
  frame: Schema.JsonObject,
  seconds: number,
) {
  const id = 'c_' + (yield* token).slice(0, 16)
  const waiting = yield* Deferred.make<Schema.Json, Problem>()
  peer.pending.set(id, waiting)
  return yield* peer.send({ ...frame, id }).pipe(
    Effect.andThen(Deferred.await(waiting)),
    Effect.onInterrupt(() =>
      frame.type === 'tool.call' || frame.type === 'function.call'
        ? peer
            .send({ type: frame.type === 'tool.call' ? 'tool.cancel' : 'function.cancel', id })
            .pipe(Effect.ignore)
        : Effect.void,
    ),
    Effect.timeout(seconds * 1000),
    Effect.ensuring(Effect.sync(() => peer.pending.delete(id))),
  )
})
export function prompts(peers: ReadonlyMap<string, Peer>, scope: 'chat' | 'task') {
  return [...peers.values()]
    .toSorted((a, b) => a.id.localeCompare(b.id))
    .flatMap(peer =>
      peer.prompts
        .filter(p => !p.scope || p.scope === 'both' || p.scope === scope)
        .map(p => ({ extension: peer.id, text: p.text })),
    )
}
const toolVisible = (toolScope: string | undefined, scope: 'chat' | 'task') =>
  !toolScope || toolScope === 'both' || toolScope === scope

export function toolExtensions(peers: ReadonlyMap<string, Peer>, scope: 'chat' | 'task') {
  return [...peers.values()]
    .filter(peer => peer.tools.some(t => toolVisible(t.scope, scope)))
    .map(peer => peer.id)
    .toSorted((a, b) => a.localeCompare(b))
}

export const searchTools = Effect.fn('Extension.searchTools')(function* (
  peers: ReadonlyMap<string, Peer>,
  scope: 'chat' | 'task',
  p: {
    readonly extension?: string | undefined
    readonly query?: string | undefined
    readonly offset?: number | undefined
  },
) {
  const matches: string[] = []
  const terms = (p.query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  for (const peer of [...peers.values()].toSorted((a, b) => a.id.localeCompare(b.id))) {
    if (p.extension && peer.id !== p.extension) continue
    for (const t of peer.tools) {
      if (!toolVisible(t.scope, scope)) continue
      const line = yield* json({
        extension: peer.id,
        tool: t.name,
        description: t.description,
        input_schema: t.input_schema,
      })
      if (terms.every(q => line.toLowerCase().includes(q))) matches.push(line)
    }
  }
  const offset = p.offset ?? 0
  return matches.slice(offset, offset + 10).join('\n') || 'No matching extension tools.'
})

const resolveToolTimeout = (
  schema: Schema.JsonObject,
  args: Schema.JsonObject,
  requested: number | undefined,
) => {
  if (requested !== undefined) return requested
  const declared = object(schema.properties) && Object.hasOwn(schema.properties, 'timeout')
  return declared && Predicate.isNumber(args.timeout) ? args.timeout : 300
}

export const executeTool = Effect.fn('Extension.executeTool')(function* (
  peers: ReadonlyMap<string, Peer>,
  scope: 'chat' | 'task',
  p: {
    readonly extension: string
    readonly tool: string
    readonly arguments?: Schema.JsonObject | undefined
    readonly timeout?: number | undefined
  },
  task?: string,
) {
  const peer = peers.get(p.extension)
  if (!peer) return yield* problem('Extension offline: ' + p.extension)
  const spec = peer.tools.find(t => t.name === p.tool && toolVisible(t.scope, scope))
  if (!spec) return yield* problem('Unknown extension tool: ' + p.extension + '.' + p.tool)
  const args = p.arguments ?? {}
  const timeout = resolveToolTimeout(spec.input_schema, args, p.timeout)
  if (!Predicate.isNumber(timeout) || timeout <= 0 || timeout > 86400)
    return yield* problem('Invalid timeout')
  const frame = { type: 'tool.call', name: spec.name, arguments: args }
  const result = yield* call(peer, task ? { ...frame, task } : frame, timeout)
  return yield* toolResult(result)
})
const headers = (input: Readonly<Record<string, string | undefined>>) =>
  Object.fromEntries(
    Object.entries(input)
      .filter(
        ([k]) =>
          ![
            'connection',
            'transfer-encoding',
            'keep-alive',
            'content-length',
            'cookie',
            'set-cookie',
          ].includes(k.toLowerCase()),
      )
      .map(([key, v]) => [key, v ?? '']),
  )
export const proxy = Effect.fn('Extension.proxy')(function* (peers: Map<string, Peer>, url: URL) {
  const req = yield* HttpServerRequest.HttpServerRequest
  const [, , id = '', ...path] = url.pathname.split('/')
  const db = yield* ExtensionStore
  const peer = peers.get(id)
  if (!peer || !(yield* db.httpEnabled(id)).length) return HttpServerResponse.empty({ status: 404 })
  const data = yield* req.arrayBuffer.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.mebibytes(1)),
  )
  const result = yield* httpResult(
    yield* call(
      peer,
      {
        type: 'http.request',
        method: req.method,
        path: '/' + path.join('/'),
        query: url.search.slice(1),
        headers: headers(req.headers),
        body_base64: Base64.encode(new Uint8Array(data)),
      },
      30,
    ),
  )
  const body =
    result.body_base64 !== undefined
      ? yield* Effect.fromResult(Base64.decode(result.body_base64))
      : bytes(result.body ?? '')
  const limit = (yield* db.byId(id))[0]?.kind === 'thread' ? 25 * 1048576 : 1048576
  if (body.length > limit) return yield* problem('Extension response too large', 502)
  return HttpServerResponse.uint8Array(body, {
    status: result.status,
    headers: headers(result.headers ?? {}),
  })
})

const toolResult = Effect.fn('Extension.toolResult')(function* (result: Schema.Json) {
  if (Predicate.isString(result)) return result
  if (imageReply(result)) {
    const images = yield* Effect.forEach(result.images, image =>
      Effect.fromResult(Base64.decode(image.data_base64)).pipe(
        Effect.map(data => ({ mime: image.mime, data })),
      ),
    )
    return { content: result.content, images }
  }
  if (object(result) && Predicate.isString(result.content)) return result.content
  return yield* json(result)
})
