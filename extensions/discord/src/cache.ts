import { Clock, Effect } from 'effect'
import type { MessengerMessage } from '@blob-1/extensions/protocol'
import type { DiscordApi } from './api.ts'
import {
  displayName,
  isTextChannelType,
  isThreadType,
  snowflakeBigInt,
  toMessengerMessage,
  type DiscordChannel,
  type DiscordGuild,
  type DiscordMember,
  type DiscordMessage,
} from './types.ts'

const recentChannelTtlMs = 30 * 60 * 1000
const recentThreadTtlMs = 2 * 60 * 60 * 1000
const recentMaxMessages = 50
const recentMaxChannels = 128
const maxSeenUsers = 4096
const directoryTtlMs = 10 * 60 * 1000

export interface CachedChannel {
  readonly id: string
  readonly name: string
  readonly guildId: string | null
  readonly parentId: string | null
  readonly isThread: boolean
}

export interface DirectoryChannel {
  readonly type: number
  readonly id: string
  readonly name: string
  readonly server: string
  readonly guildId: string
  readonly parentId: string | null
  readonly isThread: boolean
}

export interface DirectoryPerson {
  readonly id: string
  readonly name: string
  readonly username: string
  readonly bot: boolean
  readonly guildIds: readonly string[]
}

export interface DirectorySnapshot {
  readonly guilds: readonly { readonly id: string; readonly name: string }[]
  readonly channels: readonly DirectoryChannel[]
  readonly people: readonly DirectoryPerson[]
}

interface RecentEntry {
  messages: (typeof MessengerMessage.Type)[]
  expiresAt: number
  ttlMs: number
  completeFromStart: boolean
}

interface MutablePerson {
  id: string
  name: string
  username: string
  bot: boolean
  guildIds: Set<string>
}

const insertOrdered = (entry: RecentEntry, msg: typeof MessengerMessage.Type) => {
  if (entry.messages.some(m => m.message === msg.message)) return
  const key = snowflakeBigInt(msg.message)
  const index = entry.messages.findIndex(m => snowflakeBigInt(m.message) > key)
  if (index === -1) entry.messages.push(msg)
  else entry.messages.splice(index, 0, msg)
  while (entry.messages.length > recentMaxMessages) {
    entry.messages.shift()
    entry.completeFromStart = false
  }
}

const evictOldestRecent = (recent: Map<string, RecentEntry>) => {
  let oldestKey: string | null = null
  let oldestExp = Number.POSITIVE_INFINITY
  for (const [key, value] of recent) {
    if (value.expiresAt < oldestExp) {
      oldestExp = value.expiresAt
      oldestKey = key
    }
  }
  if (oldestKey) recent.delete(oldestKey)
}

export const makeDiscordCache = () => {
  const channels = new Map<string, CachedChannel>()
  const guilds = new Map<string, string>()
  const recent = new Map<string, RecentEntry>()
  const participation = new Map<string, { ownerId: string; at: string; since: number }>()
  const seenUsers = new Map<string, { readonly name: string; readonly username: string }>()
  let directoryCache: { readonly at: number; readonly data: DirectorySnapshot } | null = null

  const rememberGuild = (id: string, name: string) => {
    guilds.set(id, name)
  }

  const guildName = (id: string | null | undefined) => {
    if (!id) return ''
    return guilds.get(id) ?? id
  }

  const rememberUser = (id: string, name: string, username: string) => {
    seenUsers.delete(id)
    if (seenUsers.size >= maxSeenUsers) {
      const oldest = seenUsers.keys().next().value
      if (oldest) seenUsers.delete(oldest)
    }
    seenUsers.set(id, { name, username })
  }

  const resolveUserLabel = (userId: string): string | null => {
    const seen = seenUsers.get(userId)
    if (seen) return seen.name === seen.username ? seen.name : `${seen.name} (@${seen.username})`
    const person = directoryCache?.data.people.find(p => p.id === userId)
    if (!person) return null
    return person.name === person.username ? person.name : `${person.name} (@${person.username})`
  }

  const rememberChannel = (ch: DiscordChannel, fallbackGuildId?: string) => {
    const thread = isThreadType(ch.type)
    const guildId = ch.guild_id ?? fallbackGuildId ?? null
    channels.set(ch.id, {
      id: ch.id,
      name: ch.name ?? ch.id,
      guildId,
      parentId: thread ? (ch.parent_id ?? null) : null,
      isThread: thread,
    })
  }

  const rememberThread = (
    parentId: string,
    threadId: string,
    guildId: string | null,
    name?: string,
  ) => {
    const existing = channels.get(threadId)
    channels.set(threadId, {
      id: threadId,
      name: name ?? existing?.name ?? threadId,
      guildId: guildId ?? existing?.guildId ?? null,
      parentId,
      isThread: true,
    })
  }

  const getChannel = (channelId: string) => channels.get(channelId)

  const recordGatewayMessage = Effect.fn('DiscordCache.recordGatewayMessage')(function* (
    msg: DiscordMessage,
    ownerId: string | null,
  ) {
    rememberUser(msg.author.id, displayName(msg.author), msg.author.username)
    const now = yield* Clock.currentTimeMillis
    const id = msg.channel_id
    const entry = recent.get(id)
    if (!entry || now >= entry.expiresAt) {
      seedRecent(now, id, [toMessengerMessage(msg)], false, channels.get(id)?.isThread ?? false)
    } else {
      if (entry.messages.some(m => m.message === msg.id)) return
      entry.expiresAt = now + entry.ttlMs
      insertOrdered(entry, toMessengerMessage(msg))
    }
    const activity = participation.get(id)
    if (ownerId === msg.author.id) {
      participation.delete(id)
      if (participation.size >= recentMaxChannels) {
        const oldest = participation.keys().next().value
        if (oldest) participation.delete(oldest)
      }
      participation.set(id, { ownerId, at: msg.timestamp, since: 0 })
    } else if (activity) activity.since++
  })

  const inboxContext = (
    channelId: string,
    ownerId: string | null,
    batchIds: Set<string>,
    now: number,
  ) => {
    const entry = recent.get(channelId)
    const history =
      entry && now < entry.expiresAt
        ? entry.messages.filter(m => !batchIds.has(m.message)).slice(-25)
        : []
    const activity = participation.get(channelId)
    return { history, activity: activity?.ownerId === ownerId ? activity : undefined }
  }

  const seedRecent = (
    now: number,
    channelId: string,
    messages: readonly (typeof MessengerMessage.Type)[],
    completeFromStart: boolean,
    isThread: boolean,
  ) => {
    for (const [key, value] of recent) {
      if (now >= value.expiresAt) recent.delete(key)
    }
    if (!recent.has(channelId) && recent.size >= recentMaxChannels) evictOldestRecent(recent)
    const ttlMs = isThread ? recentThreadTtlMs : recentChannelTtlMs
    const entry: RecentEntry = {
      messages: [],
      expiresAt: now + ttlMs,
      ttlMs,
      completeFromStart,
    }
    for (const msg of messages) insertOrdered(entry, msg)
    recent.set(channelId, entry)
  }

  const getRecent = (
    now: number,
    channelId: string,
    beforeId: string | undefined,
    limit: number,
  ): readonly (typeof MessengerMessage.Type)[] | null => {
    const entry = recent.get(channelId)
    if (!entry || now >= entry.expiresAt) {
      if (entry) recent.delete(channelId)
      return null
    }
    const cutoff = beforeId ? snowflakeBigInt(beforeId) : null
    const filtered =
      cutoff !== null
        ? entry.messages.filter(m => snowflakeBigInt(m.message) < cutoff)
        : entry.messages
    if (filtered.length < limit && !entry.completeFromStart) return null
    return filtered.slice(Math.max(0, filtered.length - limit))
  }

  const invalidateRecent = (channelId: string) => {
    recent.delete(channelId)
  }

  const clearRecent = () => {
    recent.clear()
    participation.clear()
  }

  const clearDirectory = () => {
    directoryCache = null
  }

  const fetchHistory = Effect.fn('DiscordCache.fetchHistory')(function* (
    api: DiscordApi,
    channelId: string,
    beforeId: string | undefined,
    limit: number,
    isThread: boolean,
  ) {
    const now = yield* Clock.currentTimeMillis
    const cached = getRecent(now, channelId, beforeId, limit)
    if (cached) return cached
    if (!beforeId && limit <= recentMaxMessages) {
      const raw = yield* api.getMessages(channelId, { limit: recentMaxMessages })
      const ordered = raw.map(toMessengerMessage).toReversed()
      seedRecent(now, channelId, ordered, raw.length < recentMaxMessages, isThread)
      return ordered.slice(Math.max(0, ordered.length - limit))
    }
    const raw = yield* api.getMessages(channelId, { before: beforeId, limit })
    return raw.map(toMessengerMessage).toReversed()
  })

  const collectGuildDirectory = Effect.fn('DiscordCache.collectGuild')(function* (
    api: DiscordApi,
    guild: DiscordGuild,
    outChannels: DirectoryChannel[],
    peopleMap: Map<string, MutablePerson>,
  ) {
    rememberGuild(guild.id, guild.name)
    const emptyChannels: readonly DiscordChannel[] = []
    const emptyMembers: readonly DiscordMember[] = []
    const guildChannels = yield* api
      .getGuildChannels(guild.id)
      .pipe(Effect.orElseSucceed(() => emptyChannels))
    const activeThreads = yield* api
      .getActiveThreads(guild.id)
      .pipe(Effect.orElseSucceed(() => emptyChannels))
    for (const ch of [...guildChannels, ...activeThreads]) {
      if (!isTextChannelType(ch.type)) continue
      rememberChannel(ch, guild.id)
      outChannels.push({
        type: ch.type,
        id: ch.id,
        name: ch.name ?? ch.id,
        server: guild.name,
        guildId: guild.id,
        parentId: isThreadType(ch.type) ? (ch.parent_id ?? null) : null,
        isThread: isThreadType(ch.type),
      })
    }
    const members = yield* api
      .getGuildMembers(guild.id, 1000)
      .pipe(Effect.orElseSucceed(() => emptyMembers))
    for (const member of members) {
      const user = member.user
      if (!user) continue
      const name = member.nick || displayName(user)
      rememberUser(user.id, name, user.username)
      const existing = peopleMap.get(user.id)
      if (existing) existing.guildIds.add(guild.id)
      else
        peopleMap.set(user.id, {
          id: user.id,
          name,
          username: user.username,
          bot: user.bot === true,
          guildIds: new Set([guild.id]),
        })
    }
  })

  const directory = Effect.fn('DiscordCache.directory')(function* (api: DiscordApi, force = false) {
    const now = yield* Clock.currentTimeMillis
    if (!force && directoryCache && now - directoryCache.at < directoryTtlMs)
      return directoryCache.data
    const myGuilds = yield* api.getMyGuilds()
    const outChannels: DirectoryChannel[] = []
    const peopleMap = new Map<string, MutablePerson>()
    for (const guild of myGuilds) {
      yield* collectGuildDirectory(api, guild, outChannels, peopleMap)
    }
    const snapshot: DirectorySnapshot = {
      guilds: myGuilds.map(g => ({ id: g.id, name: g.name })),
      channels: outChannels,
      people: [...peopleMap.values()].map(p => ({
        id: p.id,
        name: p.name,
        username: p.username,
        bot: p.bot,
        guildIds: [...p.guildIds],
      })),
    }
    directoryCache = { at: now, data: snapshot }
    return snapshot
  })

  return {
    rememberGuild,
    guildName,
    rememberUser,
    resolveUserLabel,
    rememberChannel,
    rememberThread,
    getChannel,
    recordGatewayMessage,
    inboxContext,
    invalidateRecent,
    clearRecent,
    clearDirectory,
    fetchHistory,
    directory,
  }
}

export type DiscordCache = ReturnType<typeof makeDiscordCache>
