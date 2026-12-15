import { Duration, Effect, Ref, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import { HttpBody, HttpClient, HttpClientRequest } from 'effect/http'
import {
  DiscordActiveThreads,
  DiscordChannel,
  DiscordGuild,
  DiscordMember,
  DiscordMessage,
} from './types.ts'

const apiBase = 'https://discord.com/api/v10'

const DiscordErrorBody = Schema.fromJsonString(
  Schema.Struct({
    code: Schema.optional(Schema.Number),
    message: Schema.optional(Schema.String),
    retry_after: Schema.optional(Schema.Number),
  }),
)
const decodeErrorBody = Schema.decodeUnknownOption(DiscordErrorBody)
const decodeChannel = Schema.decodeUnknownEffect(Schema.fromJsonString(DiscordChannel))
const decodeChannels = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(DiscordChannel)),
)
const decodeMessage = Schema.decodeUnknownEffect(Schema.fromJsonString(DiscordMessage))
const decodeMessages = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(DiscordMessage)),
)
const decodeGuilds = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(DiscordGuild)))
const decodeMembers = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(DiscordMember)))
const decodeActiveThreads = Schema.decodeUnknownEffect(Schema.fromJsonString(DiscordActiveThreads))
const encodeJsonString = Schema.encodeSync(Schema.fromJsonString(Schema.Json))

const jsonPost = (endpoint: string, body: Schema.Json) =>
  HttpClientRequest.post(apiBase + endpoint).pipe(
    HttpClientRequest.setBody(HttpBody.text(encodeJsonString(body), 'application/json')),
  )

const jsonPatch = (endpoint: string, body: Schema.Json) =>
  HttpClientRequest.patch(apiBase + endpoint).pipe(
    HttpClientRequest.setBody(HttpBody.text(encodeJsonString(body), 'application/json')),
  )

export class DiscordApiError extends Schema.TaggedError<
  DiscordApiError,
  { readonly brand: unique symbol }
>()('DiscordApiError', {
  message: Schema.String,
  status: Schema.Finite,
  code: Schema.optional(Schema.Finite),
}) {}

export interface CreateMessageInput {
  readonly channelId: string
  readonly content: string
  readonly replyToMessageId?: string | undefined
  readonly mentionUserIds?: readonly string[] | undefined
  readonly pingRepliedUser?: boolean | undefined
  readonly files?: readonly { readonly name: string; readonly data_base64: string }[] | undefined
}

const emptyStrings: readonly string[] = []

const sanitizeFilename = (name: string) => {
  const clean = name.replace(/[^A-Za-z0-9._-]/g, '_')
  return clean.length > 0 ? clean : 'file'
}

const retryDelayMs = (text: string, headerValue: string | undefined) => {
  const parsed = decodeErrorBody(text)
  const retrySec =
    parsed._tag === 'Some' && parsed.value.retry_after !== undefined
      ? parsed.value.retry_after
      : Number(headerValue ?? '1')
  return Math.min(10_000, Math.max(250, Math.ceil(retrySec * 1000)))
}

const parseApiError = (status: number, text: string) => {
  const parsed = decodeErrorBody(text)
  const info = parsed._tag === 'Some' ? parsed.value : undefined
  return new DiscordApiError({
    message: info?.message ?? 'Discord API error ' + status,
    status,
    code: info?.code,
  })
}

const decodeText = <A>(
  decoder: (input: string) => Effect.Effect<A, Schema.SchemaError>,
  effect: Effect.Effect<string, DiscordApiError>,
) =>
  effect.pipe(
    Effect.flatMap(text =>
      decoder(text).pipe(
        Effect.mapError(
          e => new DiscordApiError({ message: 'Discord decode error: ' + e.message, status: 500 }),
        ),
      ),
    ),
  )

const buildMessagePayload = (input: CreateMessageInput): Schema.JsonObject => {
  const allowedMentions = {
    parse: [...emptyStrings],
    roles: [...emptyStrings],
    users: [...(input.mentionUserIds ?? [])],
    replied_user: input.pingRepliedUser === true,
  }
  const base = { allowed_mentions: allowedMentions }
  const withContent = input.content ? { ...base, content: input.content } : base
  return input.replyToMessageId
    ? {
        ...withContent,
        message_reference: {
          message_id: input.replyToMessageId,
          fail_if_not_exists: false,
        },
      }
    : withContent
}

export interface DiscordApi {
  readonly setToken: (token: string | null) => Effect.Effect<void>
  readonly getToken: Effect.Effect<string | null>
  readonly createMessage: (
    input: CreateMessageInput,
  ) => Effect.Effect<DiscordMessage, DiscordApiError>
  readonly createThreadFromMessage: (
    channelId: string,
    messageId: string,
    name: string,
  ) => Effect.Effect<boolean, DiscordApiError>
  readonly react: (
    channel: string,
    message: string,
    emoji: string,
    remove: boolean,
  ) => Effect.Effect<void, DiscordApiError>
  readonly deleteMessage: (channel: string, message: string) => Effect.Effect<void, DiscordApiError>
  readonly renameChannel: (channelId: string, name: string) => Effect.Effect<void, DiscordApiError>
  readonly triggerTyping: (channelId: string) => Effect.Effect<void, DiscordApiError>
  readonly openDm: (recipient: string) => Effect.Effect<DiscordChannel, DiscordApiError>
  readonly getChannel: (channelId: string) => Effect.Effect<DiscordChannel, DiscordApiError>
  readonly getMessage: (
    channelId: string,
    messageId: string,
  ) => Effect.Effect<DiscordMessage, DiscordApiError>
  readonly getMessages: (
    channelId: string,
    options?: { readonly before?: string | undefined; readonly limit?: number | undefined },
  ) => Effect.Effect<readonly DiscordMessage[], DiscordApiError>
  readonly getMyGuilds: () => Effect.Effect<readonly DiscordGuild[], DiscordApiError>
  readonly getGuildChannels: (
    guildId: string,
  ) => Effect.Effect<readonly DiscordChannel[], DiscordApiError>
  readonly getActiveThreads: (
    guildId: string,
  ) => Effect.Effect<readonly DiscordChannel[], DiscordApiError>
  readonly getGuildMembers: (
    guildId: string,
    limit?: number,
  ) => Effect.Effect<readonly DiscordMember[], DiscordApiError>
}

export const makeDiscordApi = Effect.gen(function* () {
  const client = yield* HttpClient.HttpClient
  const tokenRef = yield* Ref.make<string | null>(null)

  const requireToken = Effect.gen(function* () {
    const token = yield* Ref.get(tokenRef)
    if (!token)
      return yield* new DiscordApiError({ message: 'Discord is not connected', status: 503 })
    return token
  })

  const sendOnce = Effect.fn('DiscordApi.sendOnce')(function* (
    token: string,
    request: HttpClientRequest.HttpClientRequest,
  ) {
    const authed = HttpClientRequest.setHeader(request, 'Authorization', 'Bot ' + token)
    const response = yield* client
      .execute(authed)
      .pipe(Effect.mapError(e => new DiscordApiError({ message: e.message, status: 0 })))
    const text =
      response.status === 204
        ? ''
        : yield* response.text.pipe(
            Effect.mapError(
              e => new DiscordApiError({ message: e.message, status: response.status }),
            ),
          )
    return { status: response.status, retryAfter: response.headers['retry-after'], text }
  })

  const execute = Effect.fn('DiscordApi.execute')(function* (
    request: HttpClientRequest.HttpClientRequest,
  ) {
    const token = yield* requireToken
    for (let attempt = 0; attempt < 4; attempt++) {
      const { status, retryAfter, text } = yield* sendOnce(token, request)
      if (status === 429 && attempt < 3) {
        yield* Effect.sleep(Duration.millis(retryDelayMs(text, retryAfter)))
        continue
      }
      if (status < 200 || status >= 300) return yield* parseApiError(status, text)
      return text
    }
    return yield* new DiscordApiError({
      message: 'Discord rate limit retries exhausted',
      status: 429,
    })
  })

  const buildFormData = Effect.fn('DiscordApi.buildFormData')(function* (
    input: CreateMessageInput,
  ) {
    const files = input.files ?? []
    const form = new FormData()
    const payload = {
      ...buildMessagePayload(input),
      attachments: files.map((file, id) => ({ id, filename: sanitizeFilename(file.name) })),
    }
    form.append('payload_json', encodeJsonString(payload))
    for (let i = 0; i < files.length; i++) {
      const file = files[i]
      if (!file) continue
      const bytes = yield* Effect.fromResult(Base64.decode(file.data_base64)).pipe(
        Effect.mapError(
          e => new DiscordApiError({ message: 'Invalid file base64: ' + e.message, status: 400 }),
        ),
      )
      const copy = new Uint8Array(bytes.byteLength)
      copy.set(bytes)
      form.append('files[' + i + ']', new Blob([copy]), sanitizeFilename(file.name))
    }
    return form
  })

  const createMessage = Effect.fn('DiscordApi.createMessage')(function* (
    input: CreateMessageInput,
  ) {
    if (input.files && input.files.length > 0) {
      const form = yield* buildFormData(input)
      const req = HttpClientRequest.post(
        apiBase + '/channels/' + input.channelId + '/messages',
      ).pipe(HttpClientRequest.setBody(HttpBody.formData(form)))
      return yield* decodeText(decodeMessage, execute(req))
    }
    return yield* decodeText(
      decodeMessage,
      execute(jsonPost('/channels/' + input.channelId + '/messages', buildMessagePayload(input))),
    )
  })

  const createThreadFromMessage = Effect.fn('DiscordApi.createThread')(function* (
    channelId: string,
    messageId: string,
    name: string,
  ) {
    const safeName = name.trim().slice(0, 100) || 'thread'
    return yield* execute(
      jsonPost('/channels/' + channelId + '/messages/' + messageId + '/threads', {
        name: safeName,
      }),
    ).pipe(
      Effect.as(true),
      Effect.catchIf(
        err => err.code === 160004,
        () => Effect.succeed(false),
      ),
    )
  })

  const renameChannel = Effect.fn('DiscordApi.renameChannel')(function* (
    channelId: string,
    name: string,
  ) {
    const safeName = name.trim().slice(0, 100)
    if (!safeName) return
    yield* execute(jsonPatch('/channels/' + channelId, { name: safeName }))
  })

  const triggerTyping = (channelId: string) =>
    execute(HttpClientRequest.post(apiBase + '/channels/' + channelId + '/typing')).pipe(
      Effect.asVoid,
    )

  const openDm = (recipient: string) =>
    decodeText(decodeChannel, execute(jsonPost('/users/@me/channels', { recipient_id: recipient })))

  const getChannel = (channelId: string) =>
    decodeText(decodeChannel, execute(HttpClientRequest.get(apiBase + '/channels/' + channelId)))

  const getMessage = (channelId: string, messageId: string) =>
    decodeText(
      decodeMessage,
      execute(HttpClientRequest.get(apiBase + '/channels/' + channelId + '/messages/' + messageId)),
    )

  const getMessages = (
    channelId: string,
    options?: { readonly before?: string | undefined; readonly limit?: number | undefined },
  ) => {
    const params = new URLSearchParams()
    params.set('limit', String(Math.max(1, Math.min(100, options?.limit ?? 20))))
    if (options?.before) params.set('before', options.before)
    return decodeText(
      decodeMessages,
      execute(
        HttpClientRequest.get(
          apiBase + '/channels/' + channelId + '/messages?' + params.toString(),
        ),
      ),
    )
  }

  const getMyGuilds = () =>
    decodeText(decodeGuilds, execute(HttpClientRequest.get(apiBase + '/users/@me/guilds')))

  const getGuildChannels = (guildId: string) =>
    decodeText(
      decodeChannels,
      execute(HttpClientRequest.get(apiBase + '/guilds/' + guildId + '/channels')),
    )

  const getActiveThreads = (guildId: string) =>
    decodeText(
      decodeActiveThreads,
      execute(HttpClientRequest.get(apiBase + '/guilds/' + guildId + '/threads/active')),
    ).pipe(Effect.map(res => res.threads))

  const getGuildMembers = (guildId: string, limit = 1000) =>
    decodeText(
      decodeMembers,
      execute(
        HttpClientRequest.get(
          apiBase + '/guilds/' + guildId + '/members?limit=' + Math.min(1000, Math.max(1, limit)),
        ),
      ),
    )

  return {
    setToken: token => Ref.set(tokenRef, token),
    getToken: Ref.get(tokenRef),
    createMessage,
    createThreadFromMessage,
    react: (channel, message, emoji, remove) =>
      execute(
        (remove ? HttpClientRequest.delete : HttpClientRequest.put)(
          apiBase +
            '/channels/' +
            channel +
            '/messages/' +
            message +
            '/reactions/' +
            encodeURIComponent(emoji) +
            '/@me',
        ),
      ).pipe(Effect.asVoid),
    deleteMessage: (channel, message) =>
      execute(
        HttpClientRequest.delete(apiBase + '/channels/' + channel + '/messages/' + message),
      ).pipe(Effect.asVoid),
    renameChannel,
    triggerTyping,
    openDm,
    getChannel,
    getMessage,
    getMessages,
    getMyGuilds,
    getGuildChannels,
    getActiveThreads,
    getGuildMembers,
  } satisfies DiscordApi
})
