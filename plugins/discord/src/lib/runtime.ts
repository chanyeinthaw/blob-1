import { Clock, Effect, Result, Schema } from 'effect'

import type { AgentEnv } from '../agent/api.ts'
import type { MessengerImplementation } from '../agent/services/messenger.ts'
import type { Fetched, InboundMessageInput, Person, Place } from '../agent/protocol/index.ts'
import {
  decideInline,
  decideRespond,
  generateThreadTitle,
  type TriageMessage,
} from './decisions.ts'
import type {
  DiscordChannel,
  DiscordEvents,
  DiscordMessage,
  DiscordTransport,
  GuildDirectory,
} from './discordTypes.ts'
import { channelIdOf, compareSnowflakes, DiscordPluginError, placeKey } from './discordTypes.ts'
import {
  loadSettings,
  type AccessRule,
  type DiscordSettings,
  type InteractionMode,
} from './settings.ts'

const RECENT_LIMIT = 20
const CHANNEL_TTL_MS = 30 * 60 * 1000
const THREAD_TTL_MS = 2 * 60 * 60 * 1000
const DIRECTORY_TTL_MS = 10 * 60 * 1000
const MARKS = {
  seen: '👀',
  working: '⏳',
  done: '✅',
  failed: '⚠️',
} as const

const pluginError = (message: string) => new DiscordPluginError({ message })
const backend = (cause: unknown) =>
  pluginError(cause instanceof Error ? cause.message : String(cause))

const fetched = (message: DiscordMessage) => ({
  message: message.id,
  author: message.author,
  text: message.text,
  date: message.date,
  attachments: [...message.attachments],
})

const quote = (message: DiscordMessage) =>
  message.referencedMessage === null
    ? null
    : {
        message: message.referencedMessage.id,
        author: message.referencedMessage.author,
        text: message.referencedMessage.text,
        attachments: [...message.referencedMessage.attachments],
      }

// oxlint-disable-next-line eslint/complexity -- mirrors the eight-step Discord access precedence exactly.
const accessAllowed = (
  settings: DiscordSettings,
  author: string,
  guild: string | null,
  channel: string,
  thread: string | null,
  dm: boolean,
) => {
  const find = (user: string | null, scope: AccessRule['scope'], scopeId: string | null) =>
    settings.accessRules.find(
      rule => rule.userId === user && rule.scope === scope && rule.scopeId === scopeId,
    )?.effect
  if (dm) return (find(author, 'global', null) ?? settings.defaultAccess) === 'allow'
  if (thread !== null) {
    const effect = find(author, 'channel', thread)
    if (effect !== undefined) return effect === 'allow'
  }
  const userChannel = find(author, 'channel', channel)
  if (userChannel !== undefined) return userChannel === 'allow'
  const userServer = guild === null ? undefined : find(author, 'server', guild)
  if (userServer !== undefined) return userServer === 'allow'
  const userGlobal = find(author, 'global', null)
  if (userGlobal !== undefined) return userGlobal === 'allow'
  if (thread !== null) {
    const effect = find(null, 'channel', thread)
    if (effect !== undefined) return effect === 'allow'
  }
  const everyoneChannel = find(null, 'channel', channel)
  if (everyoneChannel !== undefined) return everyoneChannel === 'allow'
  const everyoneServer = guild === null ? undefined : find(null, 'server', guild)
  if (everyoneServer !== undefined) return everyoneServer === 'allow'
  return settings.defaultAccess === 'allow'
}

const interactionMode = (
  settings: DiscordSettings,
  channel: string,
  thread: string | null,
  guild: string | null,
  author: string,
) => {
  const find = (scope: 'server' | 'channel' | 'user', guildId: string | null, targetId: string) =>
    settings.interactionModes.find(
      item => item.scope === scope && item.guildId === guildId && item.targetId === targetId,
    )?.mode
  if (thread !== null) {
    const mode = find('channel', null, thread)
    if (mode !== undefined) return mode
  }
  return (
    find('channel', null, channel) ??
    (guild === null ? undefined : find('user', guild, author)) ??
    (guild === null ? undefined : find('server', null, guild)) ??
    settings.defaultInteractionMode
  )
}

const replyMode = (settings: DiscordSettings, channel: string, guild: string | null) => {
  const channelMode = settings.replyModes.find(
    item => item.scope === 'channel' && item.targetId === channel,
  )?.mode
  if (channelMode !== undefined) return channelMode
  const serverMode =
    guild === null
      ? undefined
      : settings.replyModes.find(item => item.scope === 'server' && item.targetId === guild)?.mode
  return serverMode ?? settings.defaultReplyMode
}

const splitLink = (value: string) => {
  const match =
    /^(?:https?:\/\/(?:canary\.|ptb\.)?(?:discord|discordapp)\.com|discord:\/\/-)\/channels\/(@me|\d+)\/(\d+)(?:\/(\d+))?(?:[?#].*)?$/u.exec(
      value,
    )
  if (match === null) return undefined
  const guild = match[1]
  const channel = match[2]
  const message = match[3]
  if (guild === undefined || channel === undefined) return undefined
  return {
    place: { channel, thread: null, dm: guild === '@me' },
    message,
  }
}

const watermarkKey = (place: Place) => `watermark/${place.channel}/${place.thread ?? ''}`
const isStringValue = Schema.is(Schema.String)

const pendingThreadKey = (place: Place) =>
  place.thread === null ? null : `pending-thread/${place.channel}/${place.thread}`
const seenThreadKey = (place: Place) =>
  place.thread === null ? null : `seen-thread/${place.channel}/${place.thread}`

const markThreadSeen = (place: Place) => {
  const pending = pendingThreadKey(place)
  const seen = seenThreadKey(place)
  if (pending === null || seen === null) return Effect.void
  return Agent.Kv.batch([
    { op: 'delete', key: pending },
    { op: 'set', key: seen, value: true },
  ])
}

const markThreadPending = (place: Place) => {
  const pending = pendingThreadKey(place)
  const seen = seenThreadKey(place)
  if (pending === null || seen === null) return Effect.void
  return Effect.gen(function* () {
    const existing = yield* Agent.Kv.get(seen)
    if (existing === null) yield* Agent.Kv.set(pending, true)
  })
}

interface Candidate extends TriageMessage {
  readonly guild: string | null
  readonly message: string
  readonly date: string
  readonly mentions: ReadonlyArray<Person>
  readonly addressed: boolean
  readonly earlier: number | null
  readonly kind: 'regular' | 'reply' | 'system'
}

interface Lane {
  active: boolean
  pending: Array<Candidate>
  readyAt: number | null
  firstPendingAt: number | null
}

interface RuntimeState {
  bot: Person | null
  readonly channels: Map<string, DiscordChannel>
  readonly guilds: Map<string, string>
  readonly recent: Map<string, { expires: number; messages: Array<Fetched> }>
  readonly lanes: Map<string, Lane>
  directory: { at: number; value: GuildDirectory } | null
}

const initialState = () => {
  const state: RuntimeState = {
    bot: null,
    channels: new Map(),
    guilds: new Map(),
    recent: new Map(),
    lanes: new Map(),
    directory: null,
  }
  return state
}

type PreFilterDecision = 'allow' | 'reject' | 'need-parent'

// oxlint-disable-next-line eslint/complexity -- mirrors the access pre-filter precedence and parent-flip checks.
const accessPreFilter = (
  settings: DiscordSettings,
  author: string,
  guild: string | null,
  channel: string,
  thread: string | null,
  dm: boolean,
  channelKnown: boolean,
) => {
  if (channelKnown || dm) {
    return accessAllowed(settings, author, guild, channel, thread, dm) ? 'allow' : 'reject'
  }
  const find = (user: string | null, scope: AccessRule['scope'], scopeId: string | null) =>
    settings.accessRules.find(
      rule => rule.userId === user && rule.scope === scope && rule.scopeId === scopeId,
    )?.effect
  const direct = find(author, 'channel', channel)
  const userServer = guild === null ? undefined : find(author, 'server', guild)
  const userGlobal = find(author, 'global', null)
  const everyoneDirect = find(null, 'channel', channel)
  const everyoneServer = guild === null ? undefined : find(null, 'server', guild)
  const knownEffect =
    direct ?? userServer ?? userGlobal ?? everyoneDirect ?? everyoneServer ?? settings.defaultAccess
  const step =
    direct !== undefined
      ? 1
      : userServer !== undefined
        ? 3
        : userGlobal !== undefined
          ? 4
          : everyoneDirect !== undefined
            ? 5
            : everyoneServer !== undefined
              ? 7
              : 8
  const userParentCanFlip =
    step > 2 &&
    settings.accessRules.some(
      rule => rule.userId === author && rule.scope === 'channel' && rule.effect !== knownEffect,
    )
  const everyoneParentCanFlip =
    step > 6 &&
    settings.accessRules.some(
      rule => rule.userId === null && rule.scope === 'channel' && rule.effect !== knownEffect,
    )
  if (userParentCanFlip || everyoneParentCanFlip) return 'need-parent'
  return knownEffect === 'allow' ? 'allow' : 'reject'
}

const interactionPreFilter = (
  settings: DiscordSettings,
  author: string,
  guild: string | null,
  channel: string,
  thread: string | null,
  addressed: boolean,
  channelKnown: boolean,
) => {
  if (addressed) return 'allow'
  const modeAllows = (mode: InteractionMode) =>
    mode === 'always' || (mode === 'auto' && settings.autoRespond)
  const exact = interactionMode(settings, channel, thread, guild, author)
  const decided: PreFilterDecision = modeAllows(exact) ? 'allow' : 'reject'
  const exactChannelOverride = settings.interactionModes.some(
    override => override.scope === 'channel' && override.targetId === channel,
  )
  if (channelKnown || exactChannelOverride) return decided
  const parentCanFlip = settings.interactionModes.some(
    override => override.scope === 'channel' && modeAllows(override.mode) !== modeAllows(exact),
  )
  return parentCanFlip ? 'need-parent' : decided
}

// oxlint-disable-next-line eslint/complexity -- mirrors the interaction-mode pre-filter including uncached-thread parent checks.
const preFilterMessage = (
  settings: DiscordSettings,
  state: RuntimeState,
  message: DiscordMessage,
) => {
  const bot = state.bot
  if (bot !== null && message.author.id === bot.id) return 'reject'
  if (message.kind === 'system') {
    const addressedSystem =
      message.guildId === null ||
      (bot !== null && message.mentions.some(user => user.id === bot.id)) ||
      (bot !== null && message.referencedMessage?.author.id === bot.id)
    if (!addressedSystem) return 'reject'
  }
  const dm = message.guildId === null
  const cached = state.channels.get(message.channelId)
  const thread = cached?.kind === 'thread' ? message.channelId : null
  const channel =
    cached?.kind === 'thread' ? (cached.parentId ?? message.channelId) : message.channelId
  const channelKnown = dm || cached !== undefined
  const addressed =
    dm ||
    (bot !== null && message.mentions.some(user => user.id === bot.id)) ||
    (bot !== null && message.referencedMessage?.author.id === bot.id)
  const access = accessPreFilter(
    settings,
    message.author.id,
    message.guildId,
    channel,
    thread,
    dm,
    channelKnown,
  )
  if (access === 'reject') return 'reject'
  const interaction = interactionPreFilter(
    settings,
    message.author.id,
    message.guildId,
    channel,
    thread,
    addressed,
    channelKnown,
  )
  if (interaction === 'reject') return 'reject'
  return access === 'need-parent' || interaction === 'need-parent' ? 'need-parent' : 'allow'
}

const admissionPolicy = (settings: DiscordSettings, candidate: Candidate) => {
  if (
    !accessAllowed(
      settings,
      candidate.author.id,
      candidate.guild,
      candidate.place.channel,
      candidate.place.thread,
      candidate.place.dm,
    )
  ) {
    return 'deny'
  }
  if (candidate.addressed) return 'direct'
  const mode = interactionMode(
    settings,
    candidate.place.channel,
    candidate.place.thread,
    candidate.guild,
    candidate.author.id,
  )
  if (mode === 'always') return 'direct'
  if (mode === 'mention-only') return 'deny'
  return 'triage'
}

const cacheMessage = (
  state: RuntimeState,
  message: DiscordMessage,
  place: Place | null,
  now: number,
) => {
  if (message.kind === 'system') return
  const key = message.channelId
  const ttl = place?.thread != null ? THREAD_TTL_MS : CHANNEL_TTL_MS
  const existing = state.recent.get(key)
  const messages = existing === undefined || existing.expires < now ? [] : existing.messages
  if (!messages.some(item => item.message === message.id)) {
    messages.push(fetched(message))
    messages.sort((left, right) => compareSnowflakes(left.message, right.message))
    while (messages.length > RECENT_LIMIT) messages.shift()
  }
  state.recent.set(key, { expires: now + ttl, messages })
}

const cachedHistory = (
  state: RuntimeState,
  place: Place,
  before: string | null,
  limit: number,
  now: number,
) => {
  const entry = state.recent.get(channelIdOf(place))
  if (entry === undefined || entry.expires < now) return undefined
  const rows = entry.messages.filter(
    message => before === null || compareSnowflakes(message.message, before) < 0,
  )
  return rows.slice(Math.max(0, rows.length - limit))
}

const messageToCandidate = Effect.fn('DiscordRuntime.messageToCandidate')(
  // oxlint-disable-next-line eslint/complexity -- gateway normalization and thread/quote resolution are one protocol boundary.
  function* (state: RuntimeState, transport: DiscordTransport, message: DiscordMessage) {
    const bot = state.bot
    if (bot !== null && message.author.id === bot.id) return undefined
    const dm = message.guildId === null
    const addressed =
      dm ||
      (bot !== null && message.mentions.some(user => user.id === bot.id)) ||
      (bot !== null && message.referencedMessage?.author.id === bot.id)
    if (!addressed && message.kind === 'system') return undefined
    let channel: DiscordChannel | undefined
    if (!dm) {
      channel = state.channels.get(message.channelId)
      if (channel === undefined) {
        const fetchedChannel = yield* transport.fetchChannel(message.channelId).pipe(Effect.result)
        if (Result.isFailure(fetchedChannel)) return undefined
        channel = fetchedChannel.success
        state.channels.set(channel.id, channel)
      }
    }
    const isThread = channel?.kind === 'thread'
    const parentId = isThread && channel !== undefined ? channel.parentId : null
    const place: Place = dm
      ? { channel: message.channelId, thread: null, dm: true }
      : isThread && parentId !== null
        ? { channel: parentId, thread: message.channelId, dm: false }
        : { channel: message.channelId, thread: null, dm: false }
    const parentName =
      isThread && parentId !== null
        ? (state.channels.get(parentId)?.name ?? parentId)
        : (channel?.name ?? message.channelId)
    const location = dm
      ? 'DM'
      : isThread
        ? `#${parentName} › ${channel?.name ?? message.channelId}`
        : `#${channel?.name ?? message.channelId}`
    let quoted = quote(message)
    if (
      quoted === null &&
      message.reference?.channelId != null &&
      message.reference.messageId != null
    ) {
      const fetchedQuote = yield* transport
        .fetchMessage(message.reference.channelId, message.reference.messageId)
        .pipe(Effect.result)
      if (Result.isSuccess(fetchedQuote)) {
        quoted = {
          message: fetchedQuote.success.id,
          author: fetchedQuote.success.author,
          text: fetchedQuote.success.text,
          attachments: [...fetchedQuote.success.attachments],
        }
      }
    }
    const botId = bot?.id
    const text =
      botId === undefined || botId === null
        ? message.text.trim()
        : message.text.replaceAll(`<@${botId}>`, '').replaceAll(`<@!${botId}>`, '').trim()
    return {
      place,
      guild: message.guildId,
      message: message.id,
      author: message.author,
      date: message.date,
      text,
      quote: quoted,
      attachments: [...message.attachments],
      mentions: [...message.mentions],
      location,
      earlier:
        isThread && channel?.messageCount != null ? Math.max(0, channel.messageCount - 1) : null,
      addressed,
      kind: message.kind,
    }
  },
)

const missedHistory = Effect.fn('DiscordRuntime.missedHistory')(function* (
  state: RuntimeState,
  transport: DiscordTransport,
  settings: DiscordSettings,
  candidate: Candidate,
) {
  const key = watermarkKey(candidate.place)
  const mark = yield* Agent.Kv.get(key)
  const last = isStringValue(mark?.value) ? mark.value : null
  if (last !== null && compareSnowflakes(last, candidate.message) >= 0) {
    return { missed: [], gapOpen: false }
  }
  const history = yield* transport
    .fetchMessages(channelIdOf(candidate.place), candidate.message, 20)
    .pipe(Effect.result)
  if (Result.isFailure(history)) return { missed: [], gapOpen: true }
  const botId = state.bot?.id
  const missed = history.success
    .filter(
      message =>
        compareSnowflakes(message.id, candidate.message) < 0 &&
        (last === null || compareSnowflakes(message.id, last) > 0),
    )
    .filter(message => message.author.id !== botId)
    .filter(message =>
      accessAllowed(
        settings,
        message.author.id,
        candidate.guild,
        candidate.place.channel,
        candidate.place.thread,
        candidate.place.dm,
      ),
    )
    .map(message => ({
      message: message.id,
      author: message.author,
      date: message.date,
      text: message.text,
      attachments: [...message.attachments],
    }))
    .slice(-10)
  return { missed, gapOpen: false }
})

const admitCandidate = Effect.fn('DiscordRuntime.admitCandidate')(
  // oxlint-disable-next-line eslint/complexity -- admission combines reply classification, gap fill, thread state and wake publication.
  function* (
    state: RuntimeState,
    transport: DiscordTransport,
    candidate: Candidate,
    settings: DiscordSettings,
    prefetchedHistory: ReadonlyArray<Fetched> | undefined,
  ) {
    const mode = replyMode(settings, candidate.place.channel, candidate.guild)
    let inline = false
    if (candidate.place.thread === null && !candidate.place.dm) {
      if (mode === 'direct') inline = true
      else if (mode === 'auto') {
        const history =
          prefetchedHistory ??
          cachedHistory(
            state,
            candidate.place,
            candidate.message,
            5,
            yield* Clock.currentTimeMillis,
          ) ??
          (yield* transport.fetchMessages(channelIdOf(candidate.place), candidate.message, 5).pipe(
            Effect.map(messages => messages.map(fetched)),
            Effect.orElseSucceed(() => []),
          ))
        inline = yield* decideInline(history, candidate)
      }
    }
    const gap = yield* missedHistory(state, transport, settings, candidate)
    if (candidate.addressed) {
      yield* transport
        .createReaction(channelIdOf(candidate.place), candidate.message, MARKS.seen)
        .pipe(Effect.ignore)
    }
    const input: InboundMessageInput = {
      kind: 'message',
      messenger: 'discord',
      place: candidate.place,
      guild: candidate.guild,
      message: candidate.message,
      author: candidate.author,
      date: candidate.date,
      text: candidate.text,
      quote: candidate.quote,
      attachments: [...candidate.attachments],
      mentions: [...candidate.mentions],
      location: candidate.location,
      earlier: candidate.earlier,
      addressed: candidate.addressed,
      inline,
      gapOpen: gap.gapOpen,
      missed: gap.missed,
    }
    if (!inline && candidate.place.thread === null && !candidate.place.dm) {
      yield* markThreadPending({
        channel: candidate.place.channel,
        thread: candidate.message,
        dm: false,
      })
    } else if (candidate.place.thread !== null) {
      yield* markThreadSeen(candidate.place)
    }
    yield* Agent.Chat.wake(input)
    if (!gap.gapOpen) yield* Agent.Kv.set(watermarkKey(candidate.place), candidate.message)
  },
)

const processBatch = Effect.fn('DiscordRuntime.processBatch')(
  // oxlint-disable-next-line eslint/complexity -- admission batching combines access, interaction and triage policy.
  function* (state: RuntimeState, transport: DiscordTransport, batch: ReadonlyArray<Candidate>) {
    const settings = yield* loadSettings
    const direct: Array<Candidate> = []
    const triage: Array<Candidate> = []
    for (const candidate of batch) {
      const policy = admissionPolicy(settings, candidate)
      if (policy === 'direct') direct.push(candidate)
      else if (policy === 'triage') triage.push(candidate)
    }
    for (const candidate of direct) {
      yield* admitCandidate(state, transport, candidate, settings, undefined)
    }
    if (triage.length === 0 || !settings.autoRespond) return
    const first = triage[0]
    if (first === undefined) return
    const history =
      cachedHistory(state, first.place, first.message, 10, yield* Clock.currentTimeMillis) ??
      (yield* transport.fetchMessages(channelIdOf(first.place), first.message, 10).pipe(
        Effect.map(messages => messages.map(fetched)),
        Effect.orElseSucceed(() => []),
      ))
    const respond = yield* decideRespond(
      state.bot?.id ?? null,
      state.bot?.name ?? null,
      history,
      triage,
    )
    if (!respond) return
    for (const candidate of triage) {
      yield* admitCandidate(
        state,
        transport,
        candidate,
        settings,
        candidate.message === first.message ? history : undefined,
      )
    }
  },
)

const enqueueCandidate = (state: RuntimeState, candidate: Candidate, now: number) => {
  const key = placeKey(candidate.place)
  const lane = state.lanes.get(key) ?? {
    active: false,
    pending: [],
    readyAt: null,
    firstPendingAt: null,
  }
  if (lane.pending.length === 0) lane.firstPendingAt = now
  lane.pending.push(candidate)
  if (lane.active || lane.pending.length > 1) lane.readyAt = now + 1500
  else if (lane.readyAt === null || lane.readyAt < now) lane.readyAt = now
  state.lanes.set(key, lane)
}

const takeBatch = (state: RuntimeState, key: string, now: number) => {
  const lane = state.lanes.get(key)
  if (lane === undefined || lane.active || lane.pending.length === 0) return undefined
  const firstPendingAt = lane.firstPendingAt ?? now
  const ready =
    lane.pending.length >= 10 ||
    (lane.readyAt !== null && now >= lane.readyAt) ||
    now - firstPendingAt >= 6000
  if (!ready) return undefined
  lane.active = true
  lane.firstPendingAt = null
  return lane.pending.splice(0, 10)
}

const finishBatch = (state: RuntimeState, key: string, now: number) => {
  const lane = state.lanes.get(key)
  if (lane !== undefined) {
    lane.active = false
    lane.readyAt = now + 1500
  }
}

const sanitizeFileName = (name: string) => {
  const cleaned = [...name].map(char => (/^[A-Za-z0-9._-]$/u.test(char) ? char : '_')).join('')
  return cleaned === '' ? 'file' : cleaned
}

const renderMentionText = (message: DiscordMessage) =>
  message.mentions.reduce(
    (text, user) =>
      text
        .replaceAll(`<@${user.id}>`, `@${user.name}`)
        .replaceAll(`<@!${user.id}>`, `@${user.name}`),
    message.text,
  )

const threadName = (message: DiscordMessage) => {
  const text = renderMentionText(message).trim()
  return [...(text === '' ? 'thread' : text)].slice(0, 100).join('')
}

const makeMessenger = (state: RuntimeState, transport: DiscordTransport | null) => {
  const withTransport = Effect.fn('Discord.withTransport')(function* <A>(
    use: (client: DiscordTransport) => Effect.Effect<A, Error, AgentEnv>,
  ) {
    if (transport === null) return yield* pluginError('Discord is not connected')
    return yield* use(transport).pipe(Effect.mapError(cause => backend(cause)))
  })

  const send = (outbound: Parameters<MessengerImplementation['send']>[0]) =>
    withTransport(client =>
      // oxlint-disable-next-line eslint/complexity -- Discord send semantics include replies, thread creation and fallback routing.
      Effect.gen(function* () {
        let destination = ''
        let reference: string | null = null
        let replyAuthor: string | null = null
        let createdThread = false
        let usedThread = false
        let continuing = false
        let createOnMissing = false
        let fallbackParent = false
        let titlePrompt = outbound.text
        const mention = [...outbound.mention]
        const target = outbound.target
        if (target.kind === 'reply') {
          continuing = !target.first
          if (continuing) {
            const index = mention.indexOf(target.author)
            if (index !== -1) mention.splice(index, 1)
          }
          if (target.thread && !target.place.dm && target.place.thread === null) {
            destination = target.message
            usedThread = true
            replyAuthor = target.author
            if (target.first) {
              const source = yield* client.fetchMessage(target.place.channel, target.message)
              titlePrompt = renderMentionText(source)
              createdThread = yield* client.createThreadFromMessage(
                target.place.channel,
                target.message,
                threadName(source),
              )
            }
          } else {
            destination = channelIdOf(target.place)
            reference = target.message
            replyAuthor = target.author
            usedThread = target.place.thread !== null
          }
        } else {
          destination = channelIdOf(target.place)
          usedThread = target.place.thread !== null
          createOnMissing = target.createThread
          fallbackParent = target.fallbackParent
        }
        const latest = yield* client.fetchMessages(destination, null, 10).pipe(Effect.result)
        const botId = state.bot?.id
        const lastAuthor = Result.isSuccess(latest)
          ? latest.success.findLast(message => message.kind !== 'system')?.author.id
          : undefined
        const ping =
          !continuing && (reference !== null || replyAuthor !== null) && lastAuthor !== botId
        if (replyAuthor !== null && ping) {
          const index = mention.indexOf(replyAuthor)
          if (index !== -1) mention.splice(index, 1)
          mention.unshift(replyAuthor)
        }
        const prefix = mention.map(user => `<@${user}> `).join('')
        const input = {
          channelId: destination,
          text: `${prefix}${outbound.text}`,
          mention,
          replyTo: reference,
          repliedUser: reference !== null && ping,
          files: outbound.files.map(file => ({
            name: sanitizeFileName(file.name),
            data: file.data,
          })),
        }
        const posted = yield* client.sendMessage(input).pipe(Effect.result)
        if (Result.isSuccess(posted)) {
          if (usedThread || createdThread) {
            yield* markThreadSeen({ channel: target.place.channel, thread: destination, dm: false })
          }
          if (createdThread) {
            const title = yield* generateThreadTitle(titlePrompt)
            if (title !== null) {
              yield* client.renameThread(destination, title).pipe(Effect.ignore)
            }
          }
          return { createdThread, usedThread }
        }
        const failure = posted.failure
        const missingThread = 'code' in failure && failure.code === 10_003
        if (!missingThread || (!createOnMissing && !fallbackParent)) {
          return yield* backend(failure)
        }
        if (createOnMissing && target.kind === 'to' && target.place.thread !== null) {
          const source = yield* client.fetchMessage(target.place.channel, target.place.thread)
          titlePrompt = renderMentionText(source)
          createdThread = yield* client.createThreadFromMessage(
            target.place.channel,
            target.place.thread,
            threadName(source),
          )
          yield* client.sendMessage(input)
          yield* markThreadSeen(target.place)
          if (createdThread) {
            const title = yield* generateThreadTitle(titlePrompt)
            if (title !== null) {
              yield* client.renameThread(target.place.thread, title).pipe(Effect.ignore)
            }
          }
          return { createdThread, usedThread: true }
        }
        if (fallbackParent && target.kind === 'to') {
          yield* client.sendMessage({ ...input, channelId: target.place.channel })
          return { createdThread: false, usedThread: false }
        }
        return yield* backend(failure)
      }),
    )

  const directory = () =>
    withTransport(client =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        if (state.directory !== null && now - state.directory.at < DIRECTORY_TTL_MS) {
          return state.directory.value
        }
        const value = yield* client.fetchDirectory()
        state.directory = { at: now, value }
        return value
      }),
    )

  return {
    send,
    react: input =>
      withTransport(client =>
        Effect.gen(function* () {
          const emoji =
            input.reaction.kind === 'mark' ? MARKS[input.reaction.mark] : input.reaction.emoji
          const call = input.remove ? client.deleteReaction : client.createReaction
          yield* call(channelIdOf(input.place), input.message, emoji)
          return null
        }),
      ),
    renameThread: input =>
      withTransport(client =>
        Effect.gen(function* () {
          if (input.place.thread === null) return yield* pluginError('thread required')
          yield* client.renameThread(input.place.thread, input.name)
          return null
        }),
      ),
    message: input =>
      withTransport(client =>
        client.fetchMessage(channelIdOf(input.place), input.message).pipe(Effect.map(fetched)),
      ),
    history: input =>
      withTransport(client =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis
          const cached = cachedHistory(state, input.place, input.before ?? null, input.limit, now)
          if (cached !== undefined && cached.length >= input.limit) return cached
          return yield* client
            .fetchMessages(channelIdOf(input.place), input.before ?? null, input.limit)
            .pipe(Effect.map(messages => messages.map(fetched)))
        }),
      ),
    search: input =>
      withTransport(client =>
        Effect.gen(function* () {
          if (input.scope.kind !== 'place') {
            return yield* pluginError('search across all of discord is not supported')
          }
          const needle = input.query.toLowerCase()
          const messages = yield* client.fetchMessages(channelIdOf(input.scope.place), null, 100)
          return messages
            .filter(message => message.text.toLowerCase().includes(needle))
            .slice(0, input.limit)
            .map(fetched)
        }),
      ),
    participants: input =>
      withTransport(client =>
        Effect.gen(function* () {
          if (input.scope.kind === 'messenger') {
            if (input.query === undefined) {
              return yield* pluginError('listing all members; give a query')
            }
            return yield* client.searchGuildMembers(input.query)
          }
          const needle = input.query?.toLowerCase()
          const messages = yield* client.fetchMessages(channelIdOf(input.scope.place), null, 100)
          const people = new Map<string, Person>()
          for (const message of messages) {
            if (
              needle === undefined ||
              message.author.name.toLowerCase().includes(needle) ||
              message.author.id.includes(needle)
            ) {
              people.set(message.author.id, message.author)
            }
          }
          return [...people.values()]
        }),
      ),
    channels: input =>
      Effect.map(directory(), value =>
        value.channels.filter(channel => {
          const server = input.server?.toLowerCase()
          const query = input.query?.replace(/^#/u, '').toLowerCase()
          const serverMatches =
            server === undefined ||
            channel.server.toLowerCase().includes(server) ||
            channel.guildId === input.server
          const queryMatches =
            query === undefined ||
            channel.name.toLowerCase().includes(query) ||
            channel.server.toLowerCase().includes(query)
          return serverMatches && queryMatches
        }),
      ),
    typing: input =>
      withTransport(client =>
        client.typing(channelIdOf(input.place)).pipe(
          Effect.catchIf(
            error => input.place.thread !== null && 'code' in error && error.code === 10_003,
            () => client.typing(input.place.channel),
          ),
          Effect.as(null),
        ),
      ),
    direct: input =>
      withTransport(client =>
        client
          .createDirectChannel(input.person)
          .pipe(Effect.map(channel => ({ channel: channel.id, thread: null, dm: true }))),
      ),
    resolve: input => {
      const parsed = splitLink(input.link)
      if (parsed === undefined) {
        return Effect.fail(pluginError(`invalid discord link: ${input.link}`))
      }
      return Effect.succeed(
        parsed.message === undefined
          ? { place: parsed.place }
          : { place: parsed.place, message: parsed.message },
      )
    },
    resolveThread: input =>
      withTransport(client =>
        Effect.gen(function* () {
          if (input.place.thread !== null || input.place.dm) return input.place
          const channel = yield* client.fetchChannel(input.place.channel)
          if (channel.kind === 'thread' && channel.parentId !== null) {
            return { channel: channel.parentId, thread: channel.id, dm: false }
          }
          return input.place
        }),
      ),
  } satisfies MessengerImplementation
}

export const makeDiscordRuntime = (transport: DiscordTransport | null) => {
  const state = initialState()
  const pendingMessages: Array<DiscordMessage> = []
  const messenger = makeMessenger(state, transport)

  const handleMessage = Effect.fn('DiscordRuntime.handleMessage')(function* (
    message: DiscordMessage,
  ) {
    if (transport === null) return
    const settings = yield* loadSettings
    if (preFilterMessage(settings, state, message) === 'reject') return
    cacheMessage(state, message, null, yield* Clock.currentTimeMillis)
    const candidate = yield* messageToCandidate(state, transport, message)
    if (candidate === undefined) return
    cacheMessage(state, message, candidate.place, yield* Clock.currentTimeMillis)
    enqueueCandidate(state, candidate, yield* Clock.currentTimeMillis)
  })

  const processReadyLanes = Effect.gen(function* () {
    if (transport === null) return
    for (const key of state.lanes.keys()) {
      const batch = takeBatch(state, key, yield* Clock.currentTimeMillis)
      if (batch === undefined) continue
      yield* processBatch(state, transport, batch).pipe(
        Effect.catch(cause =>
          Agent.Log.error(
            `discord admission failed: ${cause instanceof Error ? cause.message : String(cause)}`,
          ),
        ),
        Effect.ensuring(
          Clock.currentTimeMillis.pipe(Effect.map(now => finishBatch(state, key, now))),
        ),
      )
    }
  })

  const consumeMessages = Effect.gen(function* () {
    while (true) {
      const batch = pendingMessages.splice(0)
      for (const message of batch) {
        yield* handleMessage(message).pipe(
          Effect.catch(cause =>
            Agent.Log.error(
              `discord inbound handling failed: ${cause instanceof Error ? cause.message : String(cause)}`,
            ),
          ),
        )
      }
      yield* processReadyLanes
      yield* Effect.sleep('20 millis')
    }
  })

  const events: DiscordEvents = {
    ready: bot => {
      state.bot = bot
      state.recent.clear()
    },
    guild: (guild, channels) => {
      state.guilds.set(guild.id, guild.name)
      for (const channel of channels) state.channels.set(channel.id, channel)
    },
    channel: channel => {
      state.channels.set(channel.id, channel)
    },
    invalidateChannel: channelId => {
      state.recent.delete(channelId)
    },
    removeChannel: channelId => {
      state.recent.delete(channelId)
      state.channels.delete(channelId)
    },
    message: message => {
      pendingMessages.push(message)
    },
    fatal: () => {},
  }

  return { messenger, events, consumeMessages }
}
