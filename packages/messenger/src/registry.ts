import { MessengerStore } from '@blob-1/storage/messenger'
import { Context, Effect, Queue, Schema } from 'effect'
import { MessengerRegistration, type LookupMethod, type MessengerPlace } from '@blob-1/contracts'
import { problem, type Problem } from '@blob-1/shared'
import { str } from '@blob-1/shared/arguments'
import { messengerLookup } from './lookup.ts'
import { webMessenger } from './webMessenger.ts'
import { extensionMessenger } from './extensionMessenger.ts'
import { resolveTarget, receiveMessage, type Target, type Input } from './routing.ts'
import { notifyMessage } from './web.ts'

export type Transport = (frame: Schema.JsonObject) => Effect.Effect<Schema.Json, Problem>
export interface SendContext {
  readonly first: boolean
  readonly thread: boolean
}
export interface Messenger {
  readonly id: string
  readonly origins: readonly string[]
  readonly send: (
    target: Target,
    p: Schema.JsonObject,
    context: SendContext,
  ) => Effect.Effect<string, Problem>
  readonly typing?: (place: typeof MessengerPlace.Type) => Effect.Effect<void, Problem>
  readonly lookup: (
    method: LookupMethod,
    p: Schema.JsonObject,
    place: Schema.Json,
    limit: number,
  ) => Effect.Effect<string, Problem>
}
const registration = Schema.decodeUnknownEffect(MessengerRegistration)
export const makeRegistry = Effect.fn('MessengerRegistry.make')(function* (
  notifyHome: Parameters<typeof notifyMessage>[1],
) {
  const inbox = yield* Queue.unbounded<Input>()
  const web = yield* webMessenger()
  const connect = yield* extensionMessenger
  const peers = new Map<string, Messenger>([['web', web]])
  const answered = new Set<string>()
  const moved = new Set<string>()
  const disconnect = (id: string) => {
    if (id !== 'web') peers.delete(id)
  }
  const resolve = Effect.fn('MessengerRegistry.resolve')(function* (
    id: string,
    p: Schema.JsonObject,
  ) {
    const target = yield* resolveTarget(p)
    if (target.messenger !== id) return yield* problem('Token belongs to another messenger')
    return { place: target.place, message: target.original?.message ?? null }
  })
  const handle = Effect.fn('MessengerRegistry.handle')(function* (
    id: string,
    request: Transport,
    p: Schema.JsonObject,
  ) {
    if (id === 'web') return yield* problem('The web messenger is reserved')
    if (p.type === 'messenger.register') {
      const { origins } = yield* registration(p)
      peers.set(id, connect(id, origins ?? [], request))
      return { registered: true, messenger: id }
    }
    if (p.type === 'messenger.unregister') {
      disconnect(id)
      return { registered: false, messenger: id }
    }
    if (!peers.has(id)) return yield* problem('Register a messenger first')
    if (p.type === 'messenger.resolve') return yield* resolve(id, p)
    if (p.type !== 'messenger.receive')
      return yield* problem('Expected messenger.register followed by messenger.receive')
    return yield* receiveMessage(id, inbox, p)
  })
  const shouldAutoThread = (target: Target, replyKey: string | null) => {
    if (!target.original || target.place.thread) return false
    if (target.messenger !== 'web' && target.place.dm) return false
    return target.original.inline !== true || (replyKey !== null && moved.has(replyKey))
  }
  const replyContext = (target: Target, p: Schema.JsonObject) => {
    const replyKey = target.original?.message
      ? target.messenger + ':' + target.place.channel + ':' + target.original.message
      : null
    const thread = p.thread === true || shouldAutoThread(target, replyKey)
    const first = replyKey === null || !answered.has(replyKey)
    return { replyKey, first, thread }
  }
  const send = Effect.fn('MessengerRegistry.send')(function* (p: Schema.JsonObject) {
    if (p.to === 'home' && p.reply === undefined)
      return yield* problem('Use notify to send Inbox notifications')
    if (Array.from(str(p, 'text')).length > 300)
      return yield* problem('Text exceeds 300 characters. Shorten the reply.')
    const target = yield* resolveTarget(p)
    const messenger = peers.get(target.messenger)
    if (!messenger) return yield* problem('Messenger unavailable: ' + target.messenger)
    const { replyKey, first, thread } = replyContext(target, p)
    const out = yield* messenger.send(target, p, { first, thread })
    if (replyKey !== null) {
      answered.add(replyKey)
      if (thread) moved.add(replyKey)
    }
    return out
  })
  const notify = Effect.fn('MessengerRegistry.notify')(function* (p: Schema.JsonObject) {
    return yield* notifyMessage(p, notifyHome)
  })
  const typing = Effect.fn('MessengerRegistry.typing')(function* (to: number) {
    const db = yield* MessengerStore
    const [row] = yield* db.resolve(to)
    if (!row) return
    const peer = peers.get(row.messenger)
    if (!peer?.typing) return
    yield* peer
      .typing({ channel: row.channel, thread: row.thread || null, dm: !!row.dm })
      .pipe(Effect.ignore)
  })
  const endTurn = Effect.sync(() => {
    answered.clear()
  })
  const lookup = messengerLookup(peers)
  const services = yield* Effect.context<
    Effect.Services<ReturnType<typeof notifyMessage>> | MessengerStore
  >()
  const bind = Effect.provideContext(services)
  return {
    inbox,
    disconnect,
    send: (p: Schema.JsonObject) => bind(send(p)),
    notify: (p: Schema.JsonObject) => bind(notify(p)),
    typing: (to: number) => bind(typing(to)),
    endTurn,
    lookup: (...args: Parameters<typeof lookup>) => bind(lookup(...args)),
    handle: (...args: Parameters<typeof handle>) => bind(handle(...args)),
  }
})
export class MessengerRegistry extends Context.Service<
  MessengerRegistry,
  Effect.Success<ReturnType<typeof makeRegistry>>
>()('@blob-1/messenger/registry/MessengerRegistry') {}

export type MessengerHandler = (
  p: Schema.JsonObject,
) => ReturnType<typeof MessengerRegistry.Service.handle>
