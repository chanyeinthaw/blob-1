import { MessengerStore } from '@blob-1/storage/messenger'
import { Context, Effect, Queue, Schema } from 'effect'
import { MessengerRegistration, type LookupMethod } from '@blob-1/contracts'
import { problem, type Problem } from '@blob-1/shared'
import { str } from '@blob-1/shared/arguments'
import { messengerLookup } from './lookup.ts'
import { webMessenger } from './webMessenger.ts'
import { extensionMessenger } from './extensionMessenger.ts'
import { resolveTarget, receiveMessage, type Target, type Input } from './routing.ts'
import { sendMessage } from './web.ts'

export type Transport = (frame: Schema.JsonObject) => Effect.Effect<Schema.Json, Problem>
export interface Messenger {
  readonly id: string
  readonly origins: readonly string[]
  readonly send: (target: Target, p: Schema.JsonObject) => Effect.Effect<string, Problem>
  readonly lookup: (
    method: LookupMethod,
    p: Schema.JsonObject,
    place: Schema.Json,
    limit: number,
  ) => Effect.Effect<string, Problem>
}
const registration = Schema.decodeUnknownEffect(MessengerRegistration)
export const makeRegistry = Effect.fn('MessengerRegistry.make')(function* (
  notifyHome: Parameters<typeof sendMessage>[1],
) {
  const inbox = yield* Queue.unbounded<Input>()
  const web = yield* webMessenger(notifyHome)
  const connect = yield* extensionMessenger
  const peers = new Map<string, Messenger>([['web', web]])
  const disconnect = (id: string) => {
    if (id !== 'web') peers.delete(id)
  }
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
    if (p.type !== 'messenger.receive' || !peers.has(id))
      return yield* problem('Expected messenger.register followed by messenger.receive')
    return yield* receiveMessage(id, inbox, p)
  })
  const send = Effect.fn('MessengerRegistry.send')(function* (p: Schema.JsonObject) {
    if (Array.from(str(p, 'text')).length > 300)
      return yield* problem('Text exceeds 300 characters. Shorten the reply.')
    if (p.to === 'home' && p.reply === undefined) return yield* sendMessage(p, notifyHome)
    const target = yield* resolveTarget(p)
    const messenger = peers.get(target.messenger)
    if (!messenger) return yield* problem('Messenger unavailable: ' + target.messenger)
    return yield* messenger.send(target, p)
  })
  const lookup = messengerLookup(peers)
  const bind = Effect.provideService(MessengerStore, yield* MessengerStore)
  return {
    inbox,
    disconnect,
    send: (p: Schema.JsonObject) => bind(send(p)),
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
