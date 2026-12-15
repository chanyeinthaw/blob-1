import { Effect, Predicate } from 'effect'
import { extensionError, type ExtensionError } from '@blob-1/extensions/sdk'
import type {
  MessengerChannel,
  MessengerMessage,
  MessengerPerson,
  MessengerPlace,
  messengerLookups,
} from '@blob-1/extensions/protocol'
import type { DiscordApi } from './api.ts'
import type { DiscordCache } from './cache.ts'
import { messageText, parseDiscordUrl, toMessengerMessage, type DiscordMessage } from './types.ts'

const emptyMessages: readonly DiscordMessage[] = []

const resolveChannelTarget = (
  place: typeof MessengerPlace.Type | string,
): Effect.Effect<{ readonly channelId: string; readonly isThread: boolean }, ExtensionError> => {
  if (!Predicate.isString(place)) {
    const channelId = place.thread ?? place.channel
    return Effect.succeed({ channelId, isThread: Boolean(place.thread) })
  }
  const parsed = parseDiscordUrl(place)
  if (!parsed) return Effect.fail(extensionError('Invalid Discord URL: ' + place))
  return Effect.succeed({ channelId: parsed.channelId, isThread: false })
}

export const makeLookups = (api: DiscordApi, cache: DiscordCache) => {
  const message = Effect.fn('Discord.lookup.message')(function* (
    req: (typeof messengerLookups)['message']['request']['Type'],
  ): Effect.fn.Return<typeof MessengerMessage.Type, ExtensionError> {
    if ('link' in req) {
      const parsed = parseDiscordUrl(req.link)
      if (!parsed?.messageId)
        return yield* extensionError('Expected a Discord message link with message ID')
      const msg = yield* api
        .getMessage(parsed.channelId, parsed.messageId)
        .pipe(Effect.mapError(e => extensionError(e.message)))
      return toMessengerMessage(msg)
    }
    const { channelId } = yield* resolveChannelTarget(req.place)
    const msg = yield* api
      .getMessage(channelId, req.message)
      .pipe(Effect.mapError(e => extensionError(e.message)))
    return toMessengerMessage(msg)
  })

  const history = Effect.fn('Discord.lookup.history')(function* (
    req: (typeof messengerLookups)['history']['request']['Type'],
  ): Effect.fn.Return<readonly (typeof MessengerMessage.Type)[], ExtensionError> {
    const { channelId, isThread } = yield* resolveChannelTarget(req.place)
    return yield* cache
      .fetchHistory(api, channelId, req.before, req.limit, isThread)
      .pipe(Effect.mapError(e => extensionError(e.message)))
  })

  const searchChannel = Effect.fn('Discord.lookup.searchChannel')(function* (
    channelId: string,
    query: string,
    limit: number,
  ) {
    const matches: (typeof MessengerMessage.Type)[] = []
    let before: string | undefined
    for (let page = 0; page < 4 && matches.length < limit; page++) {
      const raw = yield* api
        .getMessages(channelId, { before, limit: 50 })
        .pipe(Effect.orElseSucceed(() => emptyMessages))
      if (!raw.length) break
      for (const msg of raw) {
        if (messageText(msg).toLowerCase().includes(query)) {
          matches.push(toMessengerMessage(msg))
          if (matches.length >= limit) break
        }
      }
      before = raw.at(-1)?.id
      if (raw.length < 50) break
    }
    return matches
  })

  const search = Effect.fn('Discord.lookup.search')(function* (
    req: (typeof messengerLookups)['search']['request']['Type'],
  ): Effect.fn.Return<readonly (typeof MessengerMessage.Type)[], ExtensionError> {
    const q = req.query.toLowerCase()
    if (req.place !== null) {
      const { channelId } = yield* resolveChannelTarget(req.place)
      return yield* searchChannel(channelId, q, req.limit)
    }
    const dir = yield* cache.directory(api).pipe(Effect.mapError(e => extensionError(e.message)))
    const matches: (typeof MessengerMessage.Type)[] = []
    for (const ch of dir.channels.slice(0, 12)) {
      if (matches.length >= req.limit) break
      const raw = yield* api
        .getMessages(ch.id, { limit: 50 })
        .pipe(Effect.orElseSucceed(() => emptyMessages))
      for (const msg of raw) {
        if (messageText(msg).toLowerCase().includes(q)) {
          matches.push(toMessengerMessage(msg))
          if (matches.length >= req.limit) break
        }
      }
    }
    return matches
  })

  const participants = Effect.fn('Discord.lookup.participants')(function* (
    req: (typeof messengerLookups)['participants']['request']['Type'],
  ): Effect.fn.Return<readonly (typeof MessengerPerson.Type)[], ExtensionError> {
    const dir = yield* cache.directory(api).pipe(Effect.mapError(e => extensionError(e.message)))
    const q = req.query?.toLowerCase().trim() ?? ''
    let guildFilter: string | null = null
    if (req.place !== null) {
      const { channelId } = yield* resolveChannelTarget(req.place)
      guildFilter =
        cache.getChannel(channelId)?.guildId ??
        dir.channels.find(c => c.id === channelId)?.guildId ??
        null
    }
    return dir.people
      .filter(p => !guildFilter || p.guildIds.includes(guildFilter))
      .filter(
        p =>
          !q ||
          p.name.toLowerCase().includes(q) ||
          p.username.toLowerCase().includes(q) ||
          p.id === q,
      )
      .slice(0, 100)
      .map(p => (p.bot ? { id: p.id, name: p.name, bot: true } : { id: p.id, name: p.name }))
  })

  const channels = Effect.fn('Discord.lookup.channels')(function* (
    req: (typeof messengerLookups)['channels']['request']['Type'],
  ): Effect.fn.Return<readonly (typeof MessengerChannel.Type)[], ExtensionError> {
    const dir = yield* cache.directory(api).pipe(Effect.mapError(e => extensionError(e.message)))
    const serverQ = req.server?.toLowerCase().trim() ?? ''
    const q = req.query?.toLowerCase().trim() ?? ''
    return dir.channels
      .filter(c => !serverQ || c.server.toLowerCase().includes(serverQ) || c.guildId === serverQ)
      .filter(c => !q || c.name.toLowerCase().includes(q) || c.id === q)
      .slice(0, 100)
      .map(c => ({
        id: c.id,
        name: c.name,
        server: c.server,
        guild_id: c.guildId,
        thread: c.isThread,
        url: `https://discord.com/channels/${c.guildId}/${c.id}`,
        place: {
          channel: c.isThread && c.parentId ? c.parentId : c.id,
          thread: c.isThread ? c.id : null,
          dm: false,
        },
      }))
  })

  return { message, history, search, participants, channels }
}
