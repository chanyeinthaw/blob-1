import {
  GenerationRequest,
  PromptDescriptor,
  ToolDescriptor as descriptor,
} from '../protocol/index.ts'
import type { MessengerHandler } from '@blob-1/messenger/registry'
import { DateTime, Exit, Deferred, Effect, Predicate, Schema } from 'effect'
import { ExtensionStore } from '@blob-1/storage/extensions'
import { changed, now, problem, type Problem } from '@blob-1/shared'
import { json, stringList } from '@blob-1/shared/encoding'
import { token } from '@blob-1/shared/crypto'
import {
  registerFunctions,
  type FunctionRouter,
  type RegisteredFunction,
} from '../capabilities/functions.ts'
import { appKv } from '@blob-1/storage/appKv'
import { event } from '@blob-1/storage/events'
import { secret } from '@blob-1/secrets'
import { decide } from '@blob-1/llm/decision'
import { instructions } from '@blob-1/storage'
import { recentConversation } from '@blob-1/storage/conversation'
import { slots } from '@blob-1/llm/models'
import { generate } from '@blob-1/llm'
import { Prompt } from 'effect/ai'

const tools = Schema.decodeUnknownEffect(Schema.Array(descriptor))
const prompts = Schema.decodeUnknownEffect(Schema.Array(PromptDescriptor))
const strings = Schema.decodeUnknownEffect(Schema.Array(Schema.String))
const getString = Schema.decodeUnknownEffect(Schema.NonEmptyString)
const bool = Schema.decodeUnknownEffect(Schema.Boolean)
const generation = Schema.decodeUnknownEffect(GenerationRequest)
export interface Peer {
  id: string
  send: (frame: Schema.JsonObject) => Effect.Effect<void, Problem>
  close: Effect.Effect<void>
  pending: Map<string, Deferred.Deferred<Schema.Json, Problem>>
  tools: readonly (typeof descriptor.Type)[]
  prompts: readonly (typeof PromptDescriptor.Type)[]
  functions: readonly RegisteredFunction[]
  declared: readonly string[]
  messenger: MessengerHandler
  home: boolean
  eventTimes: number[]
  log: (line: string) => void
}
export const availability = Effect.fn('availability')(function* (
  peer: Peer,
  allowed: readonly string[],
) {
  const db = yield* ExtensionStore
  const missing: string[] = [],
    unauthorized: string[] = []
  for (const name of peer.declared) {
    if (!allowed.includes(name)) unauthorized.push(name)
    else if (!(yield* db.secretExists(name)).length) missing.push(name)
  }
  return { ready: !missing.length && !unauthorized.length, missing, unauthorized }
})
const kv = Effect.fn('Extension.kv')(function* (id: string, p: Schema.JsonObject) {
  const db = yield* ExtensionStore
  if (p.type === 'kv.list') {
    const prefix = Predicate.isString(p.prefix) ? p.prefix : ''
    return {
      entries: yield* db.entries(id, prefix),
    }
  }
  const key = yield* getString(p.key)
  if (p.type === 'kv.get')
    return {
      value: (yield* db.get(id, key))[0]?.value ?? null,
    }
  if (p.type === 'kv.delete')
    return {
      deleted: !!(yield* db.deleteKey(id, key)).length,
    }
  if (p.type !== 'kv.set' || p.value === undefined) return yield* problem('Invalid kv request')
  const value = Predicate.isString(p.value) ? p.value : yield* json(p.value)
  yield* db.set({ id, key, value, now: yield* now })
  return { ok: true }
})
const activity = Effect.fn('Extension.activity')(function* (peer: Peer, p: Schema.JsonObject) {
  const db = yield* ExtensionStore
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
    const queued = yield* db.pushInbox({
      messenger: 'extension:' + id,
      channel,
      location,
      token: p.message === undefined ? yield* token : yield* getString(p.message),
      author,
      date: DateTime.formatIso(yield* DateTime.now),
      text,
    })
    return { queued }
  }
  peer.eventTimes = peer.eventTimes.filter(t => t > ts - 60)
  if (peer.eventTimes.length >= 30) return yield* problem('Extension event rate exceeded')
  peer.eventTimes.push(ts)
  return yield* event(
    'extension:' + id,
    yield* getString(p.name ?? 'event'),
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
  const db = yield* ExtensionStore
  const [row] = yield* db.allowedSecrets(id)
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
  if (['inbox.push', 'event.emit'].includes(method)) return yield* activity(peer, p)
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
  if (method.startsWith('messenger.')) return yield* peer.messenger(p)
  if (method === 'instructions.get') return { text: (yield* instructions).text }
  if (method === 'chat.recent') return { messages: yield* recentConversation(20) }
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
  if (method === 'prompts.register') {
    peer.prompts = yield* prompts(p.prompts)
    return { registered: peer.prompts.length }
  }
  if (method === 'http.enable') {
    const db = yield* ExtensionStore
    const id = peer.id
    const enabled = yield* bool(p.enabled)
    yield* db.setHttp(Number(enabled), id)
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
  if (p.type === 'log') {
    peer.log(yield* getString(p.line))
    return
  }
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
