/* oxlint-disable unicorn/consistent-function-scoping -- the transport factory intentionally keeps its protocol helpers beside the connection implementation. */
import { Effect, Fiber, Option, Result, Schema } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'
import { Socket } from 'effect/socket'

import type { ChannelInfo, Person } from '../agent/protocol/index.ts'
import type {
  DiscordChannel,
  DiscordEvents,
  DiscordGuild,
  DiscordMessage,
  DiscordTransport,
  SendMessageInput,
} from './discordTypes.ts'
import { DiscordTransportError } from './discordTypes.ts'

const API_BASE = 'https://discord.com/api/v10'
const GATEWAY_VERSION = 10
const INTENTS = (1 << 0) | (1 << 9) | (1 << 12) | (1 << 15)
const MAX_REST_RETRIES = 3
const THREAD_ALREADY_EXISTS = 16_004

interface TransportErrorInput {
  readonly message: string
  status?: number
  code?: number
}

const makeError = (message: string, status?: number, code?: number) => {
  const input: TransportErrorInput = { message }
  if (status !== undefined) input.status = status
  if (code !== undefined) input.code = code
  return new DiscordTransportError(input)
}

const errorMessage = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

const nullableString = Schema.NullOr(Schema.String)
const optionalNullableString = Schema.optionalKey(nullableString)

const ApiUser = Schema.Struct({
  id: Schema.String,
  username: Schema.String,
  global_name: optionalNullableString,
  bot: Schema.optionalKey(Schema.Boolean),
})
type ApiUser = typeof ApiUser.Type

const ApiAttachment = Schema.Struct({
  filename: Schema.String,
  content_type: optionalNullableString,
  size: Schema.Finite,
  url: Schema.String,
})

const ApiMessageReference = Schema.Struct({
  channel_id: Schema.optionalKey(Schema.String),
  message_id: Schema.optionalKey(Schema.String),
})

const ApiReferencedMessage = Schema.Struct({
  id: Schema.String,
  author: ApiUser,
  content: Schema.String,
  attachments: Schema.optionalKey(Schema.Array(ApiAttachment)),
})

const ApiMessage = Schema.Struct({
  id: Schema.String,
  channel_id: Schema.String,
  guild_id: Schema.optionalKey(Schema.String),
  author: ApiUser,
  content: Schema.optionalKey(Schema.String),
  timestamp: Schema.String,
  type: Schema.Finite,
  attachments: Schema.optionalKey(Schema.Array(ApiAttachment)),
  mentions: Schema.optionalKey(Schema.Array(ApiUser)),
  referenced_message: Schema.optionalKey(Schema.NullOr(ApiReferencedMessage)),
  message_reference: Schema.optionalKey(ApiMessageReference),
})
type ApiMessage = typeof ApiMessage.Type

const ApiChannel = Schema.Struct({
  id: Schema.String,
  guild_id: optionalNullableString,
  name: optionalNullableString,
  parent_id: optionalNullableString,
  type: Schema.Finite,
  message_count: Schema.optionalKey(Schema.Finite),
})
type ApiChannel = typeof ApiChannel.Type

const ApiGuild = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  channels: Schema.optionalKey(Schema.Array(ApiChannel)),
  threads: Schema.optionalKey(Schema.Array(ApiChannel)),
})
type ApiGuild = typeof ApiGuild.Type

const ApiMember = Schema.Struct({ user: ApiUser })

const ApiActiveThreads = Schema.Struct({ threads: Schema.Array(ApiChannel) })

const ApiGatewayBot = Schema.Struct({ url: Schema.String })

const DiscordErrorBody = Schema.Struct({
  message: Schema.optionalKey(Schema.String),
  code: Schema.optionalKey(Schema.Finite),
  retry_after: Schema.optionalKey(Schema.Finite),
})

const GatewayEnvelope = Schema.Struct({
  op: Schema.Finite,
  t: Schema.optionalKey(Schema.NullOr(Schema.String)),
  s: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  d: Schema.optionalKey(Schema.Unknown),
})

const ReadyPayload = Schema.Struct({
  user: ApiUser,
  session_id: Schema.String,
})

const ThreadListSyncPayload = Schema.Struct({ threads: Schema.Array(ApiChannel) })
const MessageDeletePayload = Schema.Struct({ channel_id: Schema.String })
const MessageBulkDeletePayload = Schema.Struct({ channel_id: Schema.String })

const isTransportError = Schema.is(DiscordTransportError)

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- this helper is the schema boundary for untrusted gateway/REST JSON.
const decodeResult = <A>(schema: Schema.Decoder<A>, value: unknown) =>
  Schema.decodeUnknownResult(schema)(value)

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- this helper is the schema boundary for untrusted gateway/REST JSON.
const decoded = <A>(schema: Schema.Decoder<A>, value: unknown) => {
  const result = decodeResult(schema, value)
  return Result.isSuccess(result) ? result.success : undefined
}

const person = (user: ApiUser) => ({
  id: user.id,
  name: user.global_name ?? user.username,
  bot: user.bot ?? false,
})

const attachments = (files: ReadonlyArray<typeof ApiAttachment.Type> | undefined) =>
  (files ?? []).map(file => ({
    name: file.filename,
    contentType: file.content_type ?? null,
    size: file.size,
    url: file.url,
  }))

const normalizeMessage = (message: ApiMessage) =>
  ({
    id: message.id,
    channelId: message.channel_id,
    guildId: message.guild_id ?? null,
    author: person(message.author),
    text: message.content ?? '',
    date: message.timestamp,
    kind: message.type === 0 ? 'regular' : message.type === 19 ? 'reply' : 'system',
    attachments: attachments(message.attachments),
    mentions: (message.mentions ?? []).map(person),
    referencedMessage:
      message.referenced_message === null || message.referenced_message === undefined
        ? null
        : {
            id: message.referenced_message.id,
            author: person(message.referenced_message.author),
            text: message.referenced_message.content,
            attachments: attachments(message.referenced_message.attachments),
          },
    reference:
      message.message_reference === undefined
        ? null
        : {
            channelId: message.message_reference.channel_id ?? null,
            messageId: message.message_reference.message_id ?? null,
          },
  }) satisfies DiscordMessage

const normalizeChannel = (channel: ApiChannel) => {
  const kind =
    channel.type === 0
      ? 'text'
      : channel.type === 5
        ? 'announcement'
        : channel.type === 10 || channel.type === 11 || channel.type === 12
          ? 'thread'
          : channel.type === 1
            ? 'dm'
            : 'other'
  return {
    id: channel.id,
    guildId: channel.guild_id ?? null,
    name: channel.name ?? '',
    parentId: channel.parent_id ?? null,
    kind,
    messageCount: channel.message_count ?? null,
  } satisfies DiscordChannel
}

const channelInfo = (channel: DiscordChannel, guild: DiscordGuild) => ({
  id: channel.id,
  name: channel.name === '' ? channel.id : channel.name,
  server: guild.name,
  guildId: guild.id,
  thread: channel.kind === 'thread',
  url: `https://discord.com/channels/${guild.id}/${channel.id}`,
})

const parseDiscordError = Effect.fn('DiscordTransport.parseError')(function* (
  response: HttpClientResponse.HttpClientResponse,
) {
  const web = HttpClientResponse.toWeb(response)
  const text = Option.isSome(web)
    ? yield* Effect.promise(() => web.value.text())
    : yield* response.text
  const statusText = Option.isSome(web) ? web.value.statusText : ''
  const json = decodeResult(Schema.fromJsonString(Schema.Unknown), text)
  if (Result.isSuccess(json)) {
    const body = decoded(DiscordErrorBody, json.success)
    return {
      message: body?.message ?? statusText,
      code: body?.code,
      retryAfter: body?.retry_after,
    }
  }
  return {
    message: text === '' ? statusText : text,
    code: undefined,
    retryAfter: undefined,
  }
})

type RestMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

interface GatewayResume {
  readonly sessionId: string
  readonly sequence: number
}

interface SocketOutcome {
  readonly resume: GatewayResume | null
  readonly code: number | null
}

type RunSocket = (
  events: DiscordEvents,
  gatewayUrl: string,
  resume: GatewayResume | null,
) => Effect.Effect<SocketOutcome, DiscordTransportError>

export const makeLeanDiscordTransport = (token: string) => {
  let closed = false
  let activeWriter: Socket.Writer | undefined

  const requestPayload = Effect.fn('DiscordTransport.requestPayload')(
    function* (method: RestMethod, path: string, body?: Schema.Json, form?: FormData) {
      const http = yield* HttpClient.HttpClient
      for (let attempt = 0; attempt <= MAX_REST_RETRIES; attempt += 1) {
        let request = HttpClientRequest.make(method)(`${API_BASE}${path}`, {
          headers: { authorization: `Bot ${token}` },
        })
        if (form !== undefined) {
          request = HttpClientRequest.bodyFormData(request, form)
        } else if (body !== undefined) {
          request = yield* HttpClientRequest.bodyJson(request, body)
        }
        const response = yield* http.execute(request)
        if (response.status === 429 && attempt < MAX_REST_RETRIES) {
          const failure = yield* parseDiscordError(response)
          yield* Effect.sleep(Math.ceil((failure.retryAfter ?? 1) * 1000))
          continue
        }
        if (response.status < 200 || response.status >= 300) {
          const failure = yield* parseDiscordError(response)
          return yield* makeError(
            failure.message ?? `Discord REST ${response.status}`,
            response.status,
            failure.code,
          )
        }
        if (response.status === 204) return { payload: null, status: response.status }
        const payload: unknown = yield* response.json
        return { payload, status: response.status }
      }
      return yield* makeError('Discord rate limit did not clear')
    },
    effect => effect.pipe(Effect.provide(FetchHttpClient.layer)),
  )

  const restError = (cause: unknown, prefix: string) =>
    isTransportError(cause) ? cause : makeError(`${prefix}: ${errorMessage(cause)}`)

  const requestJson = (method: RestMethod, path: string, body?: Schema.Json) =>
    requestPayload(method, path, body).pipe(
      Effect.mapError(cause => restError(cause, 'Discord REST failed')),
      Effect.map(response => response.payload),
    )

  const requestVoid = (method: RestMethod, path: string, body?: Schema.Json) =>
    Effect.asVoid(requestJson(method, path, body))

  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- REST payloads are decoded here before becoming domain values.
  const decodeOrFail = <A>(schema: Schema.Decoder<A>, payload: unknown, what: string) =>
    Effect.suspend(() => {
      const result = decodeResult(schema, payload)
      return Result.isSuccess(result)
        ? Effect.succeed(result.success)
        : Effect.fail(makeError(`Discord returned an invalid ${what}`))
    })

  const fetchChannel = (channelId: string) =>
    requestJson('GET', `/channels/${channelId}`).pipe(
      Effect.flatMap(payload => decodeOrFail(ApiChannel, payload, 'channel')),
      Effect.map(normalizeChannel),
    )

  const fetchMessage = (channelId: string, messageId: string) =>
    requestJson('GET', `/channels/${channelId}/messages/${messageId}`).pipe(
      Effect.flatMap(payload => decodeOrFail(ApiMessage, payload, 'message')),
      Effect.map(normalizeMessage),
    )

  const fetchMessages = (channelId: string, before: string | null, limit: number) => {
    const suffix = before === null ? '' : `&before=${encodeURIComponent(before)}`
    return requestJson(
      'GET',
      `/channels/${channelId}/messages?limit=${Math.min(Math.max(limit, 1), 100)}${suffix}`,
    ).pipe(
      Effect.flatMap(payload => decodeOrFail(Schema.Array(ApiMessage), payload, 'message list')),
      Effect.map(messages => messages.map(normalizeMessage).toReversed()),
    )
  }

  const base64Bytes = (data: string) => {
    const binary = atob(data)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    return bytes
  }

  const safeFileName = (name: string) => {
    const cleaned = [...name].map(char => (/^[A-Za-z0-9._-]$/u.test(char) ? char : '_')).join('')
    return cleaned === '' ? 'file' : cleaned
  }

  const sendMessage = Effect.fn('DiscordTransport.sendMessage')(
    function* (input: SendMessageInput) {
      const payload: Schema.MutableJson = {
        allowed_mentions: {
          parse: [],
          roles: [],
          users: [...input.mention],
          replied_user: input.repliedUser,
        },
      }
      if (input.text !== '') payload.content = input.text
      if (input.replyTo !== null) {
        payload.message_reference = { message_id: input.replyTo, fail_if_not_exists: false }
      }
      if (input.files.length === 0) {
        yield* requestPayload('POST', `/channels/${input.channelId}/messages`, payload)
        return
      }
      const form = new FormData()
      form.set('payload_json', encodeJson(payload))
      input.files.forEach((file, index) => {
        const bytes = base64Bytes(file.data)
        form.set(`files[${index}]`, new Blob([bytes]), safeFileName(file.name))
      })
      yield* requestPayload('POST', `/channels/${input.channelId}/messages`, undefined, form)
    },
    effect => effect.pipe(Effect.mapError(cause => restError(cause, 'Discord send failed'))),
  )

  const createThreadFromMessage = (parentId: string, messageId: string, name: string) =>
    requestJson('POST', `/channels/${parentId}/messages/${messageId}/threads`, { name }).pipe(
      Effect.as(true),
      Effect.catchIf(
        error => error.code === THREAD_ALREADY_EXISTS,
        () => Effect.succeed(false),
      ),
    )

  const reactionPath = (channelId: string, messageId: string, emoji: string) =>
    `/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}/@me`

  const currentUserGuilds = () =>
    requestJson('GET', '/users/@me/guilds?limit=200').pipe(
      Effect.flatMap(payload => decodeOrFail(Schema.Array(ApiGuild), payload, 'guild list')),
    )

  const guildMembers = (guildId: string) =>
    requestJson('GET', `/guilds/${guildId}/members?limit=1000`).pipe(
      Effect.flatMap(payload => decodeOrFail(Schema.Array(ApiMember), payload, 'member list')),
    )

  const guildChannels = (guildId: string) =>
    requestJson('GET', `/guilds/${guildId}/channels`).pipe(
      Effect.flatMap(payload => decodeOrFail(Schema.Array(ApiChannel), payload, 'channel list')),
    )

  const activeThreads = (guildId: string) =>
    requestJson('GET', `/guilds/${guildId}/threads/active`).pipe(
      Effect.flatMap(payload => decodeOrFail(ApiActiveThreads, payload, 'thread list')),
    )

  const fetchDirectory = Effect.fn('DiscordTransport.fetchDirectory')(function* () {
    const guilds = yield* currentUserGuilds()
    const directoryChannels: Array<ChannelInfo> = []
    const people = new Map<string, Person>()
    for (const apiGuild of guilds) {
      const guild: DiscordGuild = { id: apiGuild.id, name: apiGuild.name }
      const memberResult = yield* guildMembers(guild.id).pipe(Effect.result)
      if (Result.isSuccess(memberResult)) {
        for (const member of memberResult.success) {
          const memberPerson = person(member.user)
          people.set(memberPerson.id, memberPerson)
        }
      }
      const channels = yield* guildChannels(guild.id)
      const active = yield* activeThreads(guild.id).pipe(
        Effect.catchIf(
          error => error.status === 403,
          error =>
            Effect.logWarning(
              `Discord active threads unavailable for guild ${guild.id}: ${error.message}`,
            ).pipe(Effect.as({ threads: [] })),
        ),
      )
      const visible = [...channels, ...active.threads]
      for (const channel of visible.map(normalizeChannel)) {
        if (
          channel.kind === 'text' ||
          channel.kind === 'announcement' ||
          channel.kind === 'thread'
        ) {
          directoryChannels.push(channelInfo(channel, guild))
        }
      }
    }
    const sortedChannels = directoryChannels.toSorted((left, right) =>
      `${left.server}/${left.thread}/${left.name}/${left.id}`.localeCompare(
        `${right.server}/${right.thread}/${right.name}/${right.id}`,
      ),
    )
    const sortedPeople = [...people.values()].toSorted((left, right) =>
      `${left.name}/${left.id}`.localeCompare(`${right.name}/${right.id}`),
    )
    return { guilds, channels: sortedChannels.slice(0, 200), people: sortedPeople }
  })

  const searchGuildMembers = Effect.fn('DiscordTransport.searchGuildMembers')(function* (
    query: string,
  ) {
    const guilds = yield* currentUserGuilds()
    const found = new Map<string, Person>()
    for (const guild of guilds) {
      const members = yield* requestJson(
        'GET',
        `/guilds/${guild.id}/members/search?query=${encodeURIComponent(query)}&limit=50`,
      ).pipe(
        Effect.flatMap(payload => decodeOrFail(Schema.Array(ApiMember), payload, 'member search')),
      )
      for (const member of members) {
        const memberPerson = person(member.user)
        found.set(memberPerson.id, memberPerson)
        if (found.size >= 50) return [...found.values()]
      }
    }
    return [...found.values()]
  })

  interface GatewayState {
    bot: Person | null
  }

  const fatalCloseMessage = (code: number | null) => {
    if (code === 4004) return 'Discord rejected this token'
    if (code === 4013 || code === 4014) {
      return 'Enable the Message Content and Server Members intents for this bot'
    }
    return 'Discord closed the connection'
  }

  const socketCloseCode = (error: Socket.SocketError) =>
    error.reason._tag === 'SocketCloseError' ? error.reason.code : undefined

  // oxlint-disable-next-line eslint/complexity -- gateway dispatch mirrors the Discord event matrix handled by the port.
  const dispatchPayload = (
    events: DiscordEvents,
    eventName: string | null,
    // oxlint-disable-next-line anti-slop/no-unknown-parameters -- gateway event payloads are schema-decoded in this dispatcher.
    payload: unknown,
    state: { bot: Person | null },
  ) => {
    if (eventName === 'READY') {
      const ready = decoded(ReadyPayload, payload)
      if (ready !== undefined) {
        const bot = person(ready.user)
        state.bot = bot
        events.ready(bot)
      }
      return ready?.session_id
    }
    if (eventName === 'GUILD_CREATE' || eventName === 'GUILD_UPDATE') {
      const guild = decoded(ApiGuild, payload)
      if (guild !== undefined) {
        events.guild(
          { id: guild.id, name: guild.name },
          [...(guild.channels ?? []), ...(guild.threads ?? [])].map(normalizeChannel),
        )
      }
      return undefined
    }
    if (
      eventName === 'CHANNEL_CREATE' ||
      eventName === 'CHANNEL_UPDATE' ||
      eventName === 'THREAD_CREATE' ||
      eventName === 'THREAD_UPDATE'
    ) {
      const channel = decoded(ApiChannel, payload)
      if (channel !== undefined) events.channel(normalizeChannel(channel))
      return undefined
    }
    if (eventName === 'CHANNEL_DELETE' || eventName === 'THREAD_DELETE') {
      const channel = decoded(ApiChannel, payload)
      if (channel !== undefined) events.removeChannel(channel.id)
      return undefined
    }
    if (eventName === 'THREAD_LIST_SYNC') {
      const sync = decoded(ThreadListSyncPayload, payload)
      if (sync !== undefined) {
        for (const channel of sync.threads) events.channel(normalizeChannel(channel))
      }
      return undefined
    }
    if (eventName === 'MESSAGE_CREATE') {
      const message = decoded(ApiMessage, payload)
      if (message !== undefined) events.message(normalizeMessage(message))
      return undefined
    }
    if (eventName === 'MESSAGE_UPDATE' || eventName === 'MESSAGE_DELETE') {
      const update = decoded(MessageDeletePayload, payload)
      if (update !== undefined) events.invalidateChannel(update.channel_id)
      return undefined
    }
    if (eventName === 'MESSAGE_DELETE_BULK') {
      const update = decoded(MessageBulkDeletePayload, payload)
      if (update !== undefined) events.invalidateChannel(update.channel_id)
    }
    return undefined
  }

  const textDecoder = new TextDecoder()

  const runSocket: RunSocket = Effect.fn('DiscordTransport.runSocket')(function* (
    events: DiscordEvents,
    gatewayUrl: string,
    resume: GatewayResume | null,
  ) {
    const socket = yield* Socket.makeWebSocket(
      `${gatewayUrl}/?v=${GATEWAY_VERSION}&encoding=json`,
      { openTimeout: 'Infinity' },
    ).pipe(Effect.provide(Socket.layerWebSocketConstructorGlobal))

    return yield* Effect.scoped(
      Effect.gen(function* () {
        const reader = yield* socket.reader
        const writer = yield* socket.writer
        activeWriter = writer
        let heartbeatFiber: Fiber.Fiber<void, never> | undefined
        let sessionId = resume?.sessionId
        let sequence = resume?.sequence ?? null
        const state: GatewayState = { bot: null }
        const currentResume = () =>
          sessionId === undefined || sequence === null ? null : { sessionId, sequence }

        const heartbeat = Effect.fn('DiscordTransport.heartbeat')(function* (interval: number) {
          while (true) {
            yield* Effect.sleep(interval)
            yield* writer.write(encodeJson({ op: 1, d: sequence })).pipe(Effect.ignore)
          }
        })

        // oxlint-disable-next-line eslint/complexity -- the socket state machine handles identify, resume, heartbeat and close branches.
        const readFrames = Effect.gen(function* () {
          while (true) {
            const frames = yield* reader.pull
            for (const frame of frames) {
              const text = frame instanceof Uint8Array ? textDecoder.decode(frame) : frame
              const payload = decodeResult(Schema.fromJsonString(Schema.Unknown), text)
              if (Result.isFailure(payload)) continue
              const envelope = decoded(GatewayEnvelope, payload.success)
              if (envelope === undefined) continue
              if (envelope.s !== null && envelope.s !== undefined) sequence = envelope.s
              if (envelope.op === 10) {
                const hello = decoded(
                  Schema.Struct({ heartbeat_interval: Schema.Finite }),
                  envelope.d,
                )
                if (hello !== undefined) {
                  if (heartbeatFiber !== undefined) yield* Fiber.interrupt(heartbeatFiber)
                  heartbeatFiber = yield* Effect.forkScoped(heartbeat(hello.heartbeat_interval))
                }
                const identify =
                  resume === null
                    ? {
                        op: 2,
                        d: {
                          token,
                          intents: INTENTS,
                          properties: { os: 'linux', browser: 'blob-1', device: 'blob-1' },
                        },
                      }
                    : { op: 6, d: { token, session_id: resume.sessionId, seq: resume.sequence } }
                yield* writer.write(encodeJson(identify))
                continue
              }
              if (envelope.op === 7) {
                yield* writer.write(new Socket.CloseEvent(4000))
                continue
              }
              if (envelope.op === 9) {
                const canResume = decoded(Schema.Boolean, envelope.d) ?? false
                if (!canResume) {
                  sessionId = undefined
                  sequence = null
                }
                yield* writer.write(new Socket.CloseEvent(4000))
                continue
              }
              if (envelope.op !== 0) continue
              const eventName = envelope.t ?? null
              const newSession = dispatchPayload(events, eventName, envelope.d, state)
              if (newSession !== undefined) sessionId = newSession
            }
          }
        })

        return yield* readFrames.pipe(
          Effect.catchIf(
            (error: Socket.SocketError) => socketCloseCode(error) !== undefined,
            (error: Socket.SocketError) =>
              Effect.succeed({
                resume: currentResume(),
                code: socketCloseCode(error) ?? null,
              }),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              activeWriter = undefined
            }),
          ),
        )
      }),
    ).pipe(Effect.mapError(() => makeError('Discord gateway socket failed')))
  })

  // oxlint-disable-next-line eslint/complexity -- reconnect supervision must distinguish fatal close codes from retryable closure.
  const gatewayLoop = Effect.fn('DiscordTransport.gatewayLoop')(function* (events: DiscordEvents) {
    const gateway = yield* requestPayload('GET', '/gateway/bot')
    const decodedGateway = decoded(ApiGatewayBot, gateway.payload)
    if (decodedGateway === undefined) {
      return yield* makeError('Discord returned an invalid gateway response')
    }
    let resume: GatewayResume | null = null
    // oxlint-disable-next-line eslint/no-unmodified-loop-condition -- close() mutates the captured connection flag.
    while (!closed) {
      const result: Result.Result<SocketOutcome, DiscordTransportError> = yield* runSocket(
        events,
        decodedGateway.url,
        resume,
      ).pipe(Effect.result)
      if (Result.isFailure(result)) {
        if (closed) return
        const cause = result.failure
        if (
          isTransportError(cause) &&
          (cause.code === 4004 || cause.code === 4013 || cause.code === 4014)
        ) {
          return yield* cause
        }
        yield* Effect.sleep(2000)
        continue
      }
      const outcome: SocketOutcome = result.success
      resume = outcome.code === 4007 || outcome.code === 4009 ? null : outcome.resume
      if (closed) return
      if (outcome.code === 4004 || outcome.code === 4013 || outcome.code === 4014) {
        const message = fatalCloseMessage(outcome.code)
        events.fatal(message)
        return yield* makeError(message, undefined, outcome.code)
      }
    }
  })

  return {
    start: events =>
      gatewayLoop(events).pipe(
        Effect.mapError(cause => restError(cause, 'Discord gateway failed')),
      ),
    close: Effect.gen(function* () {
      closed = true
      if (activeWriter !== undefined) {
        yield* activeWriter.write(new Socket.CloseEvent(1000)).pipe(Effect.ignore)
      }
    }),
    fetchChannel,
    fetchMessage,
    fetchMessages,
    sendMessage,
    createThreadFromMessage,
    createReaction: (channelId, messageId, emoji) =>
      requestVoid('PUT', reactionPath(channelId, messageId, emoji)),
    deleteReaction: (channelId, messageId, emoji) =>
      requestVoid('DELETE', reactionPath(channelId, messageId, emoji)),
    typing: channelId => requestVoid('POST', `/channels/${channelId}/typing`),
    renameThread: (threadId, name) => requestVoid('PATCH', `/channels/${threadId}`, { name }),
    createDirectChannel: userId =>
      requestJson('POST', '/users/@me/channels', { recipient_id: userId }).pipe(
        Effect.flatMap(payload => decodeOrFail(ApiChannel, payload, 'direct channel')),
        Effect.map(normalizeChannel),
      ),
    fetchDirectory,
    searchGuildMembers,
  } satisfies DiscordTransport
}
