import { Effect, Schema } from 'effect'
import { messengerLookups, type LookupMethod, MessengerChannel } from '@blob-1/contracts'
import type { Messenger, Transport } from './registry.ts'
import { json } from '@blob-1/shared/encoding'
import { problem } from '@blob-1/shared'
import { str } from '@blob-1/shared/arguments'
import { destination, resolveTarget } from './routing.ts'

export const isLookup = (name: string): name is LookupMethod =>
  Object.hasOwn(messengerLookups, name)
const urlTarget = Effect.fn('Lookup.url')(function* (
  peers: ReadonlyMap<string, Messenger>,
  link: string,
) {
  const url = URL.parse(link)
  if (!url?.host) return yield* problem('Expected a destination token or messenger URL')
  const origin = url.protocol + '//' + url.host
  const matches = [...peers.values()].filter(peer => peer.origins.includes(origin))
  const [peer] = matches
  if (!peer || matches.length !== 1)
    return yield* problem('Expected one messenger registered for ' + origin)
  return { messenger: peer.id, place: link }
})
const scoped = Effect.fn('Lookup.scope')(function* (
  peers: ReadonlyMap<string, Messenger>,
  p: Schema.JsonObject,
) {
  const to = str(p, 'to')
  if (!/^d\d+$/.test(to)) {
    if (p.channel) return yield* problem('Parent channel requires a d-token')
    return yield* urlTarget(peers, to)
  }
  const { messenger, place } = yield* resolveTarget({ to })
  return { messenger, place: p.channel ? { ...place, thread: null } : place }
})
const channelDefault = Effect.fn('Lookup.default')(function* (
  peers: ReadonlyMap<string, Messenger>,
) {
  const names = [...peers.keys()].filter(name => name !== 'web')
  if (!names.length) return 'web'
  if (names.includes('discord')) return 'discord'
  if (names.length === 1) return names[0] ?? 'web'
  return yield* problem('Specify messenger: ' + ['web', ...names].join(', '))
})
const target = Effect.fn('Lookup.target')(function* (
  peers: ReadonlyMap<string, Messenger>,
  method: LookupMethod,
  p: Schema.JsonObject,
) {
  if (method === 'channels')
    return { messenger: str(p, 'messenger') || (yield* channelDefault(peers)), place: null }
  if (method === 'message' && p.link) {
    if (p.to || p.message) return yield* problem('Supply link alone or to and message')
    return yield* urlTarget(peers, str(p, 'link'))
  }
  if (['history', 'message'].includes(method)) return yield* scoped(peers, p)
  if (!!p.to === !!p.messenger) return yield* problem('Specify exactly one of to or messenger')
  if (p.to) return yield* scoped(peers, p)
  return { messenger: str(p, 'messenger'), place: null }
})
const decodeChannels = Schema.decodeUnknownEffect(Schema.Array(MessengerChannel))
const channelList = Effect.fn('Lookup.channels')(function* (
  messenger: string,
  result: Schema.Json,
) {
  const channels = yield* decodeChannels(result)
  return yield* json(
    yield* Effect.forEach(channels, channel =>
      Effect.gen(function* () {
        if (!channel.place) return channel
        return { ...channel, to: 'd' + (yield* destination(messenger, channel.place)) }
      }),
    ),
  )
})
const decodeMessage = Schema.decodeUnknownEffect(messengerLookups.message.reply)
const decodeMessages = Schema.decodeUnknownEffect(messengerLookups.history.reply)
const decodePeople = Schema.decodeUnknownEffect(messengerLookups.participants.reply)
const lookupArgs = Schema.decodeUnknownEffect(
  Schema.Struct({
    to: Schema.optionalKey(Schema.NonEmptyString),
    messenger: Schema.optionalKey(Schema.NonEmptyString),
    link: Schema.optionalKey(Schema.NonEmptyString),
    message: Schema.optionalKey(Schema.NonEmptyString),
    before: Schema.optionalKey(Schema.NonEmptyString),
    query: Schema.optionalKey(Schema.String),
    server: Schema.optionalKey(Schema.String),
    channel: Schema.optionalKey(Schema.Boolean),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
  }),
)
const requests = {
  message: Schema.decodeUnknownEffect(messengerLookups.message.request),
  history: Schema.decodeUnknownEffect(messengerLookups.history.request),
  search: Schema.decodeUnknownEffect(messengerLookups.search.request),
  participants: Schema.decodeUnknownEffect(messengerLookups.participants.request),
  channels: Schema.decodeUnknownEffect(messengerLookups.channels.request),
}
export const messengerLookup = (peers: ReadonlyMap<string, Messenger>) =>
  Effect.fn('Messenger.lookup')(function* (method: LookupMethod, input: Schema.JsonObject) {
    const p = yield* lookupArgs(input)
    if (method === 'search' && !p.query) return yield* problem('Specify a search query')
    const limit = p.limit ?? 20
    const { messenger, place } = yield* target(peers, method, p)
    const peer = peers.get(messenger)
    if (!peer) return yield* problem('Messenger unavailable: ' + messenger)
    return yield* peer.lookup(method, p, place, limit)
  })
export const extensionLookup = (messenger: string, request: Transport) =>
  Effect.fn('ExtensionMessenger.lookup')(function* (
    method: LookupMethod,
    p: Schema.JsonObject,
    place: Schema.Json,
    limit: number,
  ) {
    const args = yield* requests[method]({ ...p, place, limit })
    const result = yield* request({ ...args, type: 'messenger.' + method })
    if (method === 'channels') return yield* channelList(messenger, result)
    if (method === 'message') return yield* json(yield* decodeMessage(result))
    if (method === 'participants') return yield* json(yield* decodePeople(result))
    return yield* json(yield* decodeMessages(result))
  })
