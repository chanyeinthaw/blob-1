import { ByteSize, Deferred, Effect, Predicate, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import { SqlClient } from 'effect/sql'
import { HttpServerRequest, HttpServerResponse, HttpIncomingMessage } from 'effect/http'
import type { Peer } from './protocol.ts'
import { bytes, json } from '../shared/encoding.ts'
import { problem, type Problem } from '../shared/services.ts'
import { token } from '../shared/crypto.ts'
import type { Spec } from '../models/language.ts'

const object = Schema.is(Schema.JsonObject)
const httpResult = Schema.decodeUnknownEffect(
  Schema.Struct({
    status: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 599 })),
    headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    body: Schema.optional(Schema.String),
    body_base64: Schema.optional(Schema.String),
  }),
)
export const notifyHome = (peers: ReadonlyMap<string, Peer>, message: number, text: string) =>
  Effect.forEach(
    [...peers.values()].filter(peer => peer.home),
    peer =>
      peer.send({ type: 'home.message', message_id: message, text }).pipe(
        Effect.timeout('2 seconds'),
        Effect.catch(() =>
          Effect.logWarning('Home notification failed for ' + peer.id + ' (m' + message + ')'),
        ),
      ),
    { concurrency: 'unbounded', discard: true },
  )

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
export function dynamic(peers: Map<string, Peer>, scope: 'chat' | 'task') {
  return Array.from(peers.values()).flatMap(peer =>
    peer.tools
      .filter(t => !t.scope || t.scope === 'both' || t.scope === scope)
      .map(t => {
        const properties = object(t.input_schema.properties) ? t.input_schema.properties : {}
        const injected = !Object.hasOwn(properties, 'timeout')
        const name = 'ext_' + peer.id.replaceAll('-', '_') + '_' + t.name
        const spec: Spec = {
          name,
          description: t.description,
          input_schema: injected
            ? {
                ...t.input_schema,
                properties: {
                  ...properties,
                  timeout: {
                    type: 'number',
                    default: 300,
                    exclusiveMinimum: 0,
                    maximum: 86400,
                    description: 'Timeout in seconds',
                  },
                },
              }
            : t.input_schema,
        }
        const invoke = Effect.fn('Extension.invoke')(function* (args: Schema.JsonObject) {
          const { timeout = 300, ...rest } = args
          if (!Predicate.isNumber(timeout) || timeout <= 0 || timeout > 86400)
            return yield* problem('Invalid timeout')
          const result = yield* call(
            peer,
            { type: 'tool.call', name: t.name, arguments: injected ? rest : args },
            timeout,
          )
          if (Predicate.isString(result)) return result
          if (object(result) && Predicate.isString(result.content)) return result.content
          return yield* json(result)
        })
        return { spec, invoke }
      }),
  )
}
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
  const sql = yield* SqlClient.SqlClient
  const peer = peers.get(id)
  if (!peer || !(yield* sql`select 1 from extensions where id=${id} and http_enabled=1`).length)
    return HttpServerResponse.empty({ status: 404 })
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
  if (body.length > 1048576) return yield* problem('Extension response too large', 502)
  return HttpServerResponse.uint8Array(body, {
    status: result.status,
    headers: headers(result.headers ?? {}),
  })
})
