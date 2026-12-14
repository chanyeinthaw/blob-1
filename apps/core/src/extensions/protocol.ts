import { DateTime, Exit, Deferred, Effect, Predicate, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { changed, now, problem, type Problem } from '../shared/services.ts'
import { json, stringList } from '../shared/encoding.ts'
import { token } from '../shared/crypto.ts'
import { registerFunctions, type FunctionRouter, type RegisteredFunction } from './functions.ts'
import { appKv } from '../storage/appKv.ts'
import { event } from '../storage/events.ts'
import { secret } from '../security/secrets.ts'
import { decide } from '../models/decision.ts'
import { slots } from '../models/models.ts'
import { generate } from '../models/language.ts'
import { Prompt } from 'effect/ai'

const descriptor = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]+$/)),
  description: Schema.String,
  input_schema: Schema.JsonObject,
  scope: Schema.optional(Schema.Literals(['chat', 'task', 'both'])),
})
const tools = Schema.decodeUnknownEffect(Schema.Array(descriptor))
const strings = Schema.decodeUnknownEffect(Schema.Array(Schema.String))
const getString = Schema.decodeUnknownEffect(Schema.NonEmptyString)
const bool = Schema.decodeUnknownEffect(Schema.Boolean)
const generation = Schema.decodeUnknownEffect(
  Schema.Struct({
    prompt: Schema.NonEmptyString,
    system: Schema.optional(Schema.String),
    role: Schema.optional(Schema.Literals(['main', 'compaction', 'utility'])),
    fallback_main: Schema.optional(Schema.Boolean),
  }),
)
export interface Peer {
  id: string
  send: (frame: Schema.JsonObject) => Effect.Effect<void, Problem>
  close: Effect.Effect<void>
  pending: Map<string, Deferred.Deferred<Schema.Json, Problem>>
  tools: readonly (typeof descriptor.Type)[]
  functions: readonly RegisteredFunction[]
  declared: readonly string[]
  home: boolean
  wakes: number[]
}
export const availability = Effect.fn('availability')(function* (
  peer: Peer,
  allowed: readonly string[],
) {
  const sql = yield* SqlClient.SqlClient
  const missing: string[] = [],
    unauthorized: string[] = []
  for (const name of peer.declared) {
    if (!allowed.includes(name)) unauthorized.push(name)
    else if (!(yield* sql`select 1 from secrets where name=${name}`).length) missing.push(name)
  }
  return { ready: !missing.length && !unauthorized.length, missing, unauthorized }
})
const kv = Effect.fn('Extension.kv')(function* (id: string, p: Schema.JsonObject) {
  const sql = yield* SqlClient.SqlClient
  if (p.type === 'kv.list') {
    const prefix = Predicate.isString(p.prefix) ? p.prefix : ''
    return {
      entries: yield* sql<{
        key: string
        value: string
        updated_at: number
      }>`select key,value,updated_at from extension_kv where extension_id=${id} and substr(key,1,length(${prefix}))=${prefix} order by key`,
    }
  }
  const key = yield* getString(p.key)
  if (p.type === 'kv.get')
    return {
      value:
        (yield* sql<{
          value: string
        }>`select value from extension_kv where extension_id=${id} and key=${key}`)[0]?.value ??
        null,
    }
  if (p.type === 'kv.delete')
    return {
      deleted:
        !!(yield* sql`delete from extension_kv where extension_id=${id} and key=${key} returning key`)
          .length,
    }
  if (p.type !== 'kv.set' || p.value === undefined) return yield* problem('Invalid kv request')
  const value = Predicate.isString(p.value) ? p.value : yield* json(p.value)
  yield* sql`insert or replace into extension_kv values(${id},${key},${value},${yield* now})`
  return { ok: true }
})
const activity = Effect.fn('Extension.activity')(function* (peer: Peer, p: Schema.JsonObject) {
  const sql = yield* SqlClient.SqlClient
  const text = yield* getString(p.text)
  const id = peer.id
  const ts = yield* now
  if (p.type === 'inbox.push') {
    const channel = yield* getString(p.channel ?? 'default')
    const author = yield* json({
      id: yield* getString(p.author ?? id),
      name: p.author ?? id,
      bot: p.bot === true,
    })
    const location = yield* getString(p.channel_name ?? channel)
    yield* sql`insert into inbox_pending values(${'extension:' + id},'',${channel},${location},'',${yield* token},${author},${DateTime.formatIso(yield* DateTime.now)},${text},'[]')`
    return { queued: true }
  }
  peer.wakes = peer.wakes.filter(t => t > ts - 60)
  if (peer.wakes.length >= 30) return yield* problem('Extension wake rate exceeded')
  peer.wakes.push(ts)
  return yield* event(
    'extension:' + id,
    yield* getString(p.name ?? (p.type === 'agent.wake' ? 'wake' : 'steer')),
    text,
    Predicate.isString(p.for) ? p.for : null,
  )
})
const llm = Effect.fn('Extension.llm')(function* (p: Schema.JsonObject) {
  if (p.type === 'llm.decide') return yield* decide(p)
  const request = yield* generation(p)
  let role = request.role ?? 'utility'
  if (role === 'utility' && !(yield* slots).utility) {
    if (!request.fallback_main) return yield* problem('No utility model configured')
    role = 'main'
  }
  const { output, usage } = yield* generate(
    role === 'main' ? 'chat' : role,
    Prompt.make([
      { role: 'system', content: request.system ?? '' },
      { role: 'user', content: request.prompt },
    ]),
  )
  return {
    text: output.text,
    role,
    usage: { input: usage.inputTokens, cached: usage.cachedTokens, output: usage.outputTokens },
  }
})
const authorize = Effect.fn('Extension.authorize')(function* (id: string) {
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* sql<{
    allowed_secrets: string
  }>`select allowed_secrets from extensions where id=${id}`
  if (!row) return yield* problem('Extension removed')
  return yield* stringList(row.allowed_secrets)
})
const dispatch = Effect.fn('Extension.dispatch')(function* (
  peer: Peer,
  p: Schema.JsonObject,
  functions: FunctionRouter,
) {
  const id = peer.id
  const method = yield* getString(p.type)
  if (method.startsWith('kv.')) return yield* kv(id, p)
  if (method === 'llm.decide' || method === 'llm.generate') return yield* llm(p)
  if (['inbox.push', 'agent.wake', 'agent.steer'].includes(method)) return yield* activity(peer, p)
  if (method.startsWith('app.kv.')) return yield* appKv({ ...p, action: method.slice(7) })
  if (method === 'functions.register') return yield* registerFunctions(peer, p)
  if (method === 'functions.list')
    return functions.list(p.extension === undefined ? undefined : yield* getString(p.extension))
  if (method === 'functions.call') return yield* functions.invoke(p, { type: 'extension', id })
  return yield* configure(peer, p, method)
})
const configure = Effect.fn('Extension.configure')(function* (
  peer: Peer,
  p: Schema.JsonObject,
  method: string,
) {
  if (method === 'home.register' || method === 'home.unregister') {
    peer.home = method === 'home.register'
    yield* changed('extensions')
    return { registered: peer.home }
  }
  if (method === 'tools.register') {
    peer.tools = yield* tools(p.tools)
    yield* changed('extensions')
    return { registered: peer.tools.length }
  }
  if (method === 'http.enable') {
    const sql = yield* SqlClient.SqlClient
    const id = peer.id
    const enabled = yield* bool(p.enabled)
    yield* sql`update extensions set http_enabled=${Number(enabled)} where id=${id}`
    yield* changed('extensions')
    return { http_enabled: enabled }
  }
  return yield* secretRequest(peer, p)
})
const secretRequest = Effect.fn('Extension.secrets')(function* (peer: Peer, p: Schema.JsonObject) {
  const allowed = yield* authorize(peer.id)
  if (p.type === 'secrets.get') {
    const name = yield* getString(p.name)
    if (!allowed.includes(name)) return yield* problem('Secret access denied')
    return { name, value: yield* secret(name) }
  }
  if (p.type !== 'secrets.declare') return yield* problem('Unknown request')
  peer.declared = yield* strings(p.secrets)
  const state = yield* availability(peer, allowed)
  if (!state.ready) yield* event('extension:' + peer.id, 'waiting_for_secrets', yield* json(state))
  yield* changed('extensions')
  return state
})
export const receive = Effect.fn('Extension.receive')(function* (
  peer: Peer,
  p: Schema.JsonObject,
  functions: FunctionRouter,
) {
  if (p.type === 'response') {
    const waiting = peer.pending.get(yield* getString(p.id))
    if (waiting)
      yield* Deferred.done(
        waiting,
        p.ok === true
          ? Exit.succeed(p.result ?? null)
          : Exit.fail(problem(String(p.error ?? 'Extension failed'))),
      )
    return
  }
  const reply = yield* dispatch(peer, p, functions).pipe(
    Effect.match({
      onSuccess: result => ({ ok: true, result: result ?? null }),
      onFailure: e => ({ ok: false, error: e.message }),
    }),
  )
  if (Predicate.isString(p.id)) yield* peer.send({ ...reply, type: 'response', id: p.id })
})
