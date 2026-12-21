import { Effect, Fiber, Ref, Schema, Stream } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { Extension, fn, messenger, serve } from '@blob-1/extensions/sdk'
import type { MessengerMessage, MessengerInbound } from '@blob-1/extensions/protocol'
import { makeDiscordApi, type DiscordApi } from './api.ts'
import { makeDiscordCache, type DiscordCache } from './cache.ts'
import { DiscordConfig, isAllowedUser, makeConfigStore, type ConfigStore } from './config.ts'
import { shouldReplyInline, shouldRespond } from './decisions.ts'
import { makeBursts, type Bursts } from './burst.ts'
import { discordActions } from './actions.ts'
import { makeDelivery } from './delivery.ts'
import { isHomeChannel, makeHome } from './home.ts'
import { runGateway } from './gateway.ts'
import { makeInboxQueue, type InboxQueue } from './inbox.ts'
import { makeLookups } from './lookups.ts'
import { mentionNames } from './mentions.ts'
import {
  displayName,
  isConversationMessage,
  toAttachments,
  messageText,
  messageAuthor,
  toMessengerMessage,
  type DiscordMessage,
} from './types.ts'

const tokenSecretName = 'DISCORD_BOT_TOKEN'
const emptyHistory: readonly (typeof MessengerMessage.Type)[] = []

const StatusPerson = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  username: Schema.String,
  bot: Schema.Boolean,
})

const StatusOutput = Schema.Struct({
  connection: Schema.Literals(['off', 'connecting', 'online', 'error']),
  botId: Schema.NullOr(Schema.String),
  botName: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  tokenReady: Schema.Boolean,
  missingSecrets: Schema.Array(Schema.String),
  unauthorizedSecrets: Schema.Array(Schema.String),
  ...DiscordConfig.fields,
  channels: Schema.Array(
    Schema.Struct({ id: Schema.String, name: Schema.String, guildId: Schema.String }),
  ),
  guilds: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  people: Schema.Array(StatusPerson),
})

const resolveQuote = Effect.fn('Discord.resolveQuote')(function* (
  api: DiscordApi,
  msg: DiscordMessage,
) {
  if (msg.referenced_message) {
    return {
      message: msg.referenced_message.id,
      author: messageAuthor(msg.referenced_message),
      text: messageText(msg.referenced_message),
      attachments: toAttachments(msg.referenced_message.attachments),
    }
  }
  const ref = msg.message_reference
  if (!ref?.channel_id || !ref.message_id) return null
  const fetched = yield* api
    .getMessage(ref.channel_id, ref.message_id)
    .pipe(Effect.orElseSucceed(() => null))
  if (!fetched) return null
  return {
    message: fetched.id,
    author: messageAuthor(fetched),
    text: messageText(fetched),
    attachments: toAttachments(fetched.attachments),
  }
})

const loadCachedChannel = Effect.fn('Discord.loadCachedChannel')(function* (
  api: DiscordApi,
  cache: DiscordCache,
  channelId: string,
  guildId: string | undefined,
) {
  const existing = cache.getChannel(channelId)
  if (existing) return existing
  const fetched = yield* api.getChannel(channelId).pipe(Effect.orElseSucceed(() => null))
  if (fetched) {
    cache.rememberChannel(fetched, guildId)
    return cache.getChannel(channelId) ?? null
  }
  return null
})

const resolveChannelInfo = Effect.fn('Discord.resolveChannelInfo')(function* (
  api: DiscordApi,
  cache: DiscordCache,
  msg: DiscordMessage,
) {
  if (!msg.guild_id) {
    return {
      place: { channel: msg.channel_id, thread: null, dm: true },
      where: 'DM with ' + displayName(msg.author),
      isThread: false,
    }
  }
  const cached = yield* loadCachedChannel(api, cache, msg.channel_id, msg.guild_id)
  const isThread = Boolean(cached?.isThread || cached?.parentId)
  const parentId = isThread && cached?.parentId ? cached.parentId : msg.channel_id
  const guildLabel = cache.guildName(msg.guild_id)
  const channelLabel = '#' + (cached?.name ?? msg.channel_id)
  return {
    place: { channel: parentId, thread: isThread ? msg.channel_id : null, dm: false },
    where: guildLabel ? `${channelLabel} in ${guildLabel}` : channelLabel,
    isThread,
  }
})

const isAddressedToBot = (msg: DiscordMessage, botId: string) =>
  !msg.guild_id ||
  (msg.mentions?.some(u => u.id === botId) ?? false) ||
  msg.referenced_message?.author.id === botId

const enqueueObservation = (inboxQueue: InboxQueue, msg: DiscordMessage, where: string) =>
  msg.guild_id
    ? inboxQueue.enqueue({
        channelId: msg.channel_id,
        guildId: msg.guild_id,
        where,
        message: toMessengerMessage(msg),
      })
    : Effect.void

const isIgnorableMessage = (msg: DiscordMessage, botId: string) =>
  msg.author.id === botId || !isConversationMessage(msg.type)

const retext = <A extends { readonly text: string }>(item: A, tag: (text: string) => string) => ({
  ...item,
  text: tag(item.text),
})
const deliverInbound = Effect.fn('Discord.deliverInbound')(function* (
  raw: typeof MessengerInbound.Type,
  history: readonly (typeof MessengerMessage.Type)[] | null,
  config: DiscordConfig,
  botId: string,
  tag: (text: string) => string,
) {
  const inbound = raw.quote
    ? { ...retext(raw, tag), quote: retext(raw.quote, tag) }
    : retext(raw, tag)
  const missed = history
    ?.filter(m => m.author.id !== botId && isAllowedUser(config, m.author.id))
    .map(m => retext(m, tag))
  yield* (yield* Extension).messenger
    .receive(missed ? { ...inbound, ordered: true, missed } : inbound)
    .pipe(Effect.catch(Effect.logWarning))
})
interface Arrival {
  readonly msg: DiscordMessage
  readonly info: Effect.Success<ReturnType<typeof resolveChannelInfo>>
  readonly authorName: string
  readonly text: string
  readonly attachments: ReturnType<typeof toAttachments>
  readonly history: readonly (typeof MessengerMessage.Type)[] | null
  readonly config: DiscordConfig
  readonly botId: string
  readonly botName: string
}
const recentOf = (arrival: Arrival) => arrival.history ?? emptyHistory
const byMessageId = (a: Arrival, b: Arrival) =>
  a.msg.id.length - b.msg.id.length || a.msg.id.localeCompare(b.msg.id)

const deliver = Effect.fn('Discord.deliver')(function* (
  api: DiscordApi,
  cache: DiscordCache,
  arrival: Arrival,
  addressed: boolean,
  inline: boolean,
) {
  const { msg, info } = arrival
  const inbound = {
    place: info.place,
    message: msg.id,
    text: arrival.text,
    author: messageAuthor(msg),
    where: info.where,
    inline,
    unaddressed: !addressed,
    quote: yield* resolveQuote(api, msg),
    attachments: arrival.attachments,
  }
  const tag = mentionNames(cache, true, { id: arrival.botId, name: arrival.botName })
  yield* deliverInbound(inbound, arrival.history, arrival.config, arrival.botId, tag)
})

const replyInline = (cache: DiscordCache, arrival: Arrival, text: string) =>
  !arrival.msg.guild_id || arrival.info.isThread
    ? Effect.succeed(true)
    : shouldReplyInline({
        where: arrival.info.where,
        history: recentOf(arrival).slice(-5),
        authorName: arrival.authorName,
        text,
        named: mentionNames(cache, false, { id: arrival.botId, name: arrival.botName }),
      })

const incoming = (item: Arrival) => ({
  authorId: item.msg.author.id,
  authorName: item.authorName,
  text: item.text,
  attachments: item.attachments.map(a => a.name),
})

const decideBurst = (api: DiscordApi, cache: DiscordCache, inboxQueue: InboxQueue) =>
  Effect.fn('Discord.decideBurst')(function* (items: readonly Arrival[]) {
    const [first, ...rest] = items
    if (!first) return
    const respond = yield* shouldRespond({
      botId: first.botId,
      botName: first.botName,
      where: first.info.where,
      ownerId: first.config.ownerUserId,
      named: mentionNames(cache, false, { id: first.botId, name: first.botName }),
      history: recentOf(first),
      messages: [incoming(first), ...rest.map(incoming)],
    })
    if (!respond) {
      for (const item of items) {
        if (item.msg.referenced_message?.author.id === item.config.ownerUserId) {
          yield* enqueueObservation(inboxQueue, item.msg, item.info.where)
        } else {
          yield* inboxQueue.store(
            item.msg.channel_id,
            item.info.where,
            toMessengerMessage(item.msg),
          )
        }
      }
      return
    }
    const inline = yield* replyInline(cache, first, items.map(item => item.text).join('\n'))
    for (const item of items) yield* deliver(api, cache, item, false, inline)
  })

const withReplyContext = Effect.fn('Discord.withReplyContext')(function* (
  api: DiscordApi,
  msg: DiscordMessage,
) {
  const referenceId = msg.message_reference?.message_id
  if (msg.referenced_message || !referenceId) return msg
  const quoted = yield* api
    .getMessage(msg.message_reference?.channel_id ?? msg.channel_id, referenceId)
    .pipe(
      Effect.catch(error =>
        Effect.logWarning('Discord reply lookup failed', error).pipe(Effect.as(null)),
      ),
    )
  return quoted ? { ...msg, referenced_message: quoted } : msg
})

const handleInboundMessage = (
  configStore: ConfigStore,
  api: DiscordApi,
  cache: DiscordCache,
  inboxQueue: InboxQueue,
  bursts: Bursts<Arrival>,
) =>
  Effect.fn('Discord.onMessage')(function* (msg: DiscordMessage, botId: string, botName: string) {
    const config = yield* Ref.get(configStore.ref)
    if (!isIgnorableMessage(msg, botId)) msg = yield* withReplyContext(api, msg)
    if (isConversationMessage(msg.type)) {
      yield* cache.recordGatewayMessage(msg, config.ownerUserId)
    }
    if (isIgnorableMessage(msg, botId)) return
    const attachments = toAttachments(msg.attachments)
    const text = messageText(msg)
    if (!text.trim() && !attachments.length) return

    const info = yield* resolveChannelInfo(api, cache, msg)
    if (!isAllowedUser(config, msg.author.id)) {
      yield* enqueueObservation(inboxQueue, msg, info.where)
      return
    }
    const history = yield* cache
      .fetchHistory(api, msg.channel_id, msg.id, 10, info.isThread)
      .pipe(Effect.orElseSucceed(() => null))
    const arrival: Arrival = {
      msg,
      info,
      authorName: displayName(msg.author) + (messageAuthor(msg).bot ? ' (bot)' : ''),
      text,
      attachments,
      history,
      config,
      botId,
      botName,
    }
    if (!isAddressedToBot(msg, botId)) return yield* bursts.add(msg.channel_id, arrival)
    yield* bursts.settle(msg.channel_id)
    yield* deliver(api, cache, arrival, true, yield* replyInline(cache, arrival, text))
  })

const program = Effect.gen(function* () {
  const configStore = yield* makeConfigStore
  const api = yield* makeDiscordApi
  const cache = makeDiscordCache()
  const inboxQueue = makeInboxQueue(configStore, cache)
  const lookups = makeLookups(api, cache)
  const home = makeHome(configStore, api)
  const delivery = makeDelivery(api, cache)
  const bursts = makeBursts(byMessageId, decideBurst(api, cache, inboxQueue))
  const onMessage = handleInboundMessage(configStore, api, cache, inboxQueue, bursts)

  const getStatusHandler = Effect.fn('Discord.getStatus')(function* (input: {
    readonly refresh?: boolean | undefined
  }) {
    const ext = yield* Extension
    const conn = yield* Ref.get(configStore.connection)
    const cfg = yield* Ref.get(configStore.ref)
    const secrets = yield* ext.secrets.state
    const dir =
      conn.status === 'online'
        ? yield* cache.directory(api, input.refresh === true).pipe(Effect.orElseSucceed(() => null))
        : null
    return {
      connection: conn.status,
      botId: conn.status === 'online' ? conn.botId : null,
      botName: conn.status === 'online' ? conn.botName : null,
      error: conn.status === 'error' ? conn.message : null,
      tokenReady:
        !secrets.missing.includes(tokenSecretName) &&
        !secrets.unauthorized.includes(tokenSecretName),
      missingSecrets: [...secrets.missing],
      unauthorizedSecrets: [...secrets.unauthorized],
      home: cfg.home,
      channels:
        dir?.channels
          .filter(ch => isHomeChannel(ch.type))
          .map(({ id, name, guildId }) => ({ id, name, guildId })) ?? [],
      ownerUserId: cfg.ownerUserId,
      allowedUserIds: [...cfg.allowedUserIds],
      guilds: dir ? [...dir.guilds] : [],
      people: dir
        ? dir.people.map(p => ({
            id: p.id,
            name: p.name,
            username: p.username,
            bot: p.bot,
          }))
        : [],
    }
  })

  const getStatus = fn({
    name: 'get_status',
    description:
      'Return Discord connection state, home destination, owner, allowed users, server channels and members.',
    kind: 'query',
    input: Schema.Struct({ refresh: Schema.optional(Schema.Boolean) }),
    output: StatusOutput,
    handler: getStatusHandler,
  })

  const setOwner = fn({
    name: 'set_owner',
    description: 'Set or clear the Discord user ID representing the owner.',
    kind: 'mutation',
    input: Schema.Struct({ ownerUserId: Schema.NullOr(Schema.String) }),
    output: DiscordConfig,
    handler: ({ ownerUserId }) =>
      configStore.setOwner(ownerUserId).pipe(Effect.tap(() => home.sync)),
  })

  const setHome = fn({
    name: 'set_home',
    description:
      'Forward home notifications to a Discord server channel ID, "dm" for the owner, or null to disable.',
    kind: 'mutation',
    input: Schema.Struct({ home: DiscordConfig.fields.home }),
    output: DiscordConfig,
    handler: ({ home: destination }) => home.set(destination),
  })

  const setAllowlist = fn({
    name: 'set_allowlist',
    description: 'Set the global Discord user ID allowlist.',
    kind: 'mutation',
    input: Schema.Struct({ allowedUserIds: Schema.Array(Schema.String) }),
    output: DiscordConfig,
    handler: ({ allowedUserIds }) => configStore.setAllowlist(allowedUserIds),
  })

  const gatewaySupervisor = Effect.gen(function* () {
    const ext = yield* Extension
    yield* configStore.load
    yield* inboxQueue.run.pipe(Effect.forkScoped)

    let currentToken: string | null = null
    let gatewayFiber: Fiber.Fiber<void, never> | null = null

    const syncToken = Effect.gen(function* () {
      const secrets = yield* ext.secrets.state
      const ready =
        !secrets.missing.includes(tokenSecretName) &&
        !secrets.unauthorized.includes(tokenSecretName)
      const nextToken = ready
        ? yield* ext.secrets.get(tokenSecretName).pipe(
            Effect.map(v => v.trim() || null),
            Effect.orElseSucceed(() => null),
          )
        : null
      if (nextToken === currentToken && (nextToken === null || gatewayFiber !== null)) return
      currentToken = nextToken
      if (gatewayFiber) {
        yield* Fiber.interrupt(gatewayFiber)
        gatewayFiber = null
      }
      yield* api.setToken(nextToken)
      yield* home.sync
      if (!nextToken) {
        yield* Ref.set(configStore.connection, { status: 'off' })
        return
      }
      gatewayFiber = yield* runGateway(nextToken, configStore, api, cache, {
        onMessage,
      }).pipe(Effect.forkScoped)
    })

    yield* syncToken
    yield* ext.secrets.updates.pipe(
      Stream.runForEach(() => syncToken),
      Effect.forkScoped,
    )
  })

  yield* serve({
    secrets: [tokenSecretName],
    prompts: [
      {
        text: [
          "Discord is monitored for you: important activity wakes you as a `discord_inbox` event, and the rest appears in the check-in inbox. You don't need watches, schedules or tasks just to monitor Discord channels.",
          '',
          'Before telling the owner about Discord activity:',
          '- Skip it if they already know: they posted after it (`messages_since="0"`) or were recently active in that conversation (`last_active`).',
          "- Report only what's new since they last saw it, and only once.",
          '- Report requests, questions, decisions, deadlines and incidents that involve them. Skip chatter, messages between other people and routine bot notices.',
          "- Say who, what and what's needed, with the message link, and pass the owner's ID from `<owner>` in `mention` (not as `<@id>` in `text`).",
        ].join('\n'),
        scope: 'chat',
      },
    ],
    tools: discordActions(api, configStore),
    functions: [getStatus, setOwner, setHome, setAllowlist],
    home: { register: false, onMessage: home.onMessage },
    messenger: messenger({
      origins: ['https://discord.com', 'https://ptb.discord.com', 'https://canary.discord.com'],
      send: delivery.send,
      typing: delivery.typing,
      message: lookups.message,
      history: lookups.history,
      search: lookups.search,
      participants: lookups.participants,
      channels: lookups.channels,
    }),
    run: gatewaySupervisor,
  })
}).pipe(Effect.provide(FetchHttpClient.layer))

void Effect.runPromise(program)
