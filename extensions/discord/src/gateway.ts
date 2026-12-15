import { Deferred, Duration, Effect, Fiber, Predicate, Queue, Random, Ref, Schema } from 'effect'
import {
  DiscordChannel,
  DiscordMessage,
  DiscordUser,
  displayName,
  type DiscordChannel as DiscordChannelType,
} from './types.ts'
import type { ConfigStore } from './config.ts'
import type { DiscordApi } from './api.ts'
import type { DiscordCache } from './cache.ts'

const defaultGatewayUrl = 'wss://gateway.discord.gg/?v=10&encoding=json'
const gatewayIntents = (1 << 0) | (1 << 9) | (1 << 12) | (1 << 15)
const fatalCloseCodes = new Set([4004, 4010, 4011, 4012, 4013, 4014])

const GatewayEnvelope = Schema.fromJsonString(
  Schema.Struct({
    op: Schema.Number,
    s: Schema.optional(Schema.NullOr(Schema.Number)),
    t: Schema.optional(Schema.NullOr(Schema.String)),
    d: Schema.optional(Schema.Json),
  }),
)
const HelloPayload = Schema.Struct({ heartbeat_interval: Schema.Number })
const ReadyPayload = Schema.Struct({
  user: DiscordUser,
  session_id: Schema.String,
  resume_gateway_url: Schema.optional(Schema.String),
})
const GuildCreatePayload = Schema.Struct({
  id: Schema.String,
  name: Schema.optional(Schema.String),
  channels: Schema.optional(Schema.Array(DiscordChannel)),
  threads: Schema.optional(Schema.Array(DiscordChannel)),
})
const ThreadListSyncPayload = Schema.Struct({
  guild_id: Schema.optional(Schema.String),
  threads: Schema.Array(DiscordChannel),
})
const ChannelIdPayload = Schema.Struct({ channel_id: Schema.String })

const decodeEnvelope = Schema.decodeUnknownOption(GatewayEnvelope)
const decodeHello = Schema.decodeUnknownOption(HelloPayload)
const decodeReady = Schema.decodeUnknownOption(ReadyPayload)
const decodeGuildCreate = Schema.decodeUnknownOption(GuildCreatePayload)
const decodeChannel = Schema.decodeUnknownOption(DiscordChannel)
const decodeThreadListSync = Schema.decodeUnknownOption(ThreadListSyncPayload)
const decodeChannelId = Schema.decodeUnknownOption(ChannelIdPayload)
const decodeMessage = Schema.decodeUnknownOption(DiscordMessage)
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Json))

type SocketEvent =
  | { readonly _tag: 'open' }
  | { readonly _tag: 'message'; readonly data: string }
  | { readonly _tag: 'close'; readonly code: number; readonly reason: string }
  | { readonly _tag: 'error'; readonly message: string }

interface GatewaySession {
  botId: string | null
  botName: string
  sessionId: string | null
  resumeUrl: string | null
  seq: number | null
}

export interface GatewayCallbacks<R> {
  readonly onMessage: (
    msg: DiscordMessage,
    botId: string,
    botName: string,
  ) => Effect.Effect<void, never, R>
}

const sendWs = (ws: WebSocket, payload: Schema.JsonObject) => {
  if (ws.readyState === WebSocket.OPEN) ws.send(encodeJson(payload))
}

const cacheGuild = (data: Schema.Json | undefined, cache: DiscordCache) => {
  const guild = decodeGuildCreate(data)
  if (guild._tag !== 'Some') return
  if (guild.value.name) cache.rememberGuild(guild.value.id, guild.value.name)
  const all: readonly DiscordChannelType[] = [
    ...(guild.value.channels ?? []),
    ...(guild.value.threads ?? []),
  ]
  for (const ch of all) cache.rememberChannel(ch, guild.value.id)
}

const channelEvents = new Set([
  'CHANNEL_CREATE',
  'CHANNEL_UPDATE',
  'THREAD_CREATE',
  'THREAD_UPDATE',
])
const invalidationEvents = new Set(['MESSAGE_UPDATE', 'MESSAGE_DELETE', 'MESSAGE_DELETE_BULK'])

const handleCacheDispatch = (
  eventType: string,
  data: Schema.Json | undefined,
  cache: DiscordCache,
) => {
  if (eventType === 'GUILD_CREATE') {
    cacheGuild(data, cache)
    return
  }
  if (channelEvents.has(eventType)) {
    const ch = decodeChannel(data)
    if (ch._tag === 'Some') cache.rememberChannel(ch.value)
    return
  }
  if (eventType === 'THREAD_LIST_SYNC') {
    const sync = decodeThreadListSync(data)
    if (sync._tag === 'Some') {
      for (const ch of sync.value.threads) cache.rememberChannel(ch, sync.value.guild_id)
    }
    return
  }
  if (invalidationEvents.has(eventType)) {
    const target = decodeChannelId(data)
    if (target._tag === 'Some') cache.invalidateRecent(target.value.channel_id)
  }
}

const sendIdentifyOrResume = (ws: WebSocket, token: string, session: GatewaySession) => {
  if (session.sessionId && session.seq !== null) {
    sendWs(ws, {
      op: 6,
      d: { token, session_id: session.sessionId, seq: session.seq },
    })
    return
  }
  sendWs(ws, {
    op: 2,
    d: {
      token,
      intents: gatewayIntents,
      properties: { os: 'linux', browser: 'blob-1', device: 'blob-1' },
    },
  })
}

const openGatewaySocket = (url: string, queue: Queue.Queue<SocketEvent>) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const socket = new WebSocket(url)
      socket.addEventListener('open', () => Queue.offerUnsafe(queue, { _tag: 'open' }))
      socket.addEventListener('message', ev =>
        Queue.offerUnsafe(queue, { _tag: 'message', data: String(ev.data) }),
      )
      socket.addEventListener('close', ev =>
        Queue.offerUnsafe(queue, { _tag: 'close', code: ev.code, reason: ev.reason }),
      )
      socket.addEventListener('error', () =>
        Queue.offerUnsafe(queue, { _tag: 'error', message: 'Gateway WebSocket error' }),
      )
      return socket
    }),
    socket =>
      Effect.sync(() => {
        if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
          socket.close(1000)
        }
      }),
  )

const handleReady = Effect.fn('DiscordGateway.handleReady')(function* (
  data: Schema.Json | undefined,
  session: GatewaySession,
  configStore: ConfigStore,
  api: DiscordApi,
  cache: DiscordCache,
) {
  const ready = decodeReady(data)
  if (ready._tag !== 'Some') return
  session.botId = ready.value.user.id
  session.botName = displayName(ready.value.user)
  session.sessionId = ready.value.session_id
  session.resumeUrl = ready.value.resume_gateway_url ?? null
  cache.clearRecent()
  cache.clearDirectory()
  yield* Ref.set(configStore.connection, {
    status: 'online',
    botId: session.botId,
    botName: session.botName,
  })
  yield* cache.directory(api, true).pipe(Effect.ignore, Effect.forkDetach)
})

const runSingleConnection = <R>(
  token: string,
  session: GatewaySession,
  configStore: ConfigStore,
  api: DiscordApi,
  cache: DiscordCache,
  callbacks: GatewayCallbacks<R>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<SocketEvent>()
      const url = session.resumeUrl
        ? session.resumeUrl.replace(/\/$/, '') + '/?v=10&encoding=json'
        : defaultGatewayUrl
      const ws = yield* openGatewaySocket(url, queue)

      let heartbeatFiber: Fiber.Fiber<void, never> | null = null
      let acked = true

      const startHeartbeat = Effect.fn('DiscordGateway.startHeartbeat')(function* (
        intervalMs: number,
      ) {
        if (heartbeatFiber) yield* Fiber.interrupt(heartbeatFiber)
        acked = true
        const jitter = yield* Random.next
        const initialDelay = Math.max(250, Math.floor(intervalMs * jitter))
        heartbeatFiber = yield* Effect.gen(function* () {
          yield* Effect.sleep(Duration.millis(initialDelay))
          while (true) {
            if (!acked) {
              ws.close(4000, 'Heartbeat ACK timeout')
              return
            }
            acked = false
            sendWs(ws, { op: 1, d: session.seq })
            yield* Effect.sleep(Duration.millis(intervalMs))
          }
        }).pipe(Effect.forkScoped)
      })

      const handleDispatch = Effect.fn('DiscordGateway.handleDispatch')(function* (
        eventType: string,
        data: Schema.Json | undefined,
      ) {
        if (eventType === 'READY') {
          yield* handleReady(data, session, configStore, api, cache)
          return
        }
        if (eventType === 'MESSAGE_CREATE') {
          const msg = decodeMessage(data)
          if (msg._tag === 'Some' && session.botId) {
            yield* callbacks
              .onMessage(msg.value, session.botId, session.botName)
              .pipe(Effect.forkDetach)
          }
          return
        }
        handleCacheDispatch(eventType, data, cache)
      })

      const handlePayload = Effect.fn('DiscordGateway.handlePayload')(function* (raw: string) {
        const envelope = decodeEnvelope(raw)
        if (envelope._tag !== 'Some') return
        const frame = envelope.value
        if (Predicate.isNumber(frame.s)) session.seq = frame.s
        if (frame.op === 10) {
          const hello = decodeHello(frame.d)
          if (hello._tag !== 'Some') return
          yield* startHeartbeat(hello.value.heartbeat_interval)
          sendIdentifyOrResume(ws, token, session)
          return
        }
        if (frame.op === 1) {
          sendWs(ws, { op: 1, d: session.seq })
          return
        }
        if (frame.op === 11) {
          acked = true
          return
        }
        if (frame.op === 7) {
          ws.close(4000, 'Reconnect requested')
          return
        }
        if (frame.op === 9) {
          if (frame.d !== true) {
            session.sessionId = null
            session.resumeUrl = null
            session.seq = null
          }
          ws.close(4000, 'Invalid session')
          return
        }
        if (frame.op === 0 && frame.t) yield* handleDispatch(frame.t, frame.d)
      })

      while (true) {
        const event = yield* Queue.take(queue)
        if (event._tag === 'message') {
          yield* handlePayload(event.data)
          continue
        }
        if (event._tag === 'close') {
          const reason = event.reason ? ': ' + event.reason : ''
          return {
            fatal: fatalCloseCodes.has(event.code),
            message: `Discord gateway closed (${event.code}${reason})`,
          } as const
        }
      }
    }),
  )

export const runGateway = Effect.fn('DiscordGateway.run')(function* <R>(
  token: string,
  configStore: ConfigStore,
  api: DiscordApi,
  cache: DiscordCache,
  callbacks: GatewayCallbacks<R>,
) {
  const session: GatewaySession = {
    botId: null,
    botName: 'Discord Bot',
    sessionId: null,
    resumeUrl: null,
    seq: null,
  }
  let backoffMs = 1000
  yield* api.setToken(token)
  yield* Ref.set(configStore.connection, { status: 'connecting' })

  while (true) {
    const outcome = yield* runSingleConnection(token, session, configStore, api, cache, callbacks)
    if (outcome.fatal) {
      yield* api.setToken(null)
      yield* Ref.set(configStore.connection, { status: 'error', message: outcome.message })
      return yield* Deferred.await(yield* Deferred.make<never>())
    }
    yield* Ref.set(configStore.connection, { status: 'connecting' })
    yield* Effect.sleep(Duration.millis(backoffMs))
    backoffMs = Math.min(30_000, backoffMs * 2)
  }
})
