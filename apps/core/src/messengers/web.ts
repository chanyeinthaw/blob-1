import { Clock, Context, DateTime, Effect, Layer, Schema } from 'effect'
import { SqlClient } from 'effect/sql'

import type { Outbound, Person, Place, Reaction } from '@blob-1/plugin-protocol'

import type { StoreError } from '../store/errors.ts'
import { storeError } from '../store/errors.ts'
import { Messengers } from './Messengers.ts'
import type { MessengersOperationError } from './Messengers.ts'
import { backend, unsupported } from './types.ts'
import type { MessengersError } from './types.ts'

const WEB_NAME = 'web'
const WEB_MAX_TEXT = 20_000

const TYPING_MS = 12_000

const webOwner: Person = { id: 'owner', name: 'Owner', bot: false }

const webPlace: Place = { channel: WEB_NAME, thread: null, dm: true }

interface WebMessage {
  readonly id: number
  readonly bot: boolean
  readonly text: string
  readonly createdAt: number
}

interface WebStatus {
  readonly working: boolean
  readonly typingUntil: number | undefined
}

class WebChatError extends Schema.TaggedError<WebChatError, { readonly brand: unique symbol }>()(
  'WebChatError',
  { message: Schema.String },
) {}

export interface WebChatConfig {
  readonly notify: () => void
}

interface AgentStatus {
  readonly working: Set<string>
  typingUntil: number
}

export interface WebChatService {
  readonly attach: (agentId: string) => Effect.Effect<void, MessengersError>
  readonly detach: (agentId: string) => Effect.Effect<void>
  readonly post: (
    agentId: string,
    text: string,
  ) => Effect.Effect<void, WebChatError | StoreError | MessengersOperationError>
  readonly messages: (
    agentId: string,
    before: number | undefined,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<WebMessage>, StoreError>
  readonly message: (
    agentId: string,
    id: number,
  ) => Effect.Effect<WebMessage | undefined, StoreError>
  readonly status: (agentId: string) => Effect.Effect<WebStatus>
}

export class WebChat extends Context.Service<WebChat, WebChatService>()(
  '@blob-1/core/messengers/web/WebChat',
) {
  static readonly layer = (config: WebChatConfig) => Layer.effect(WebChat, makeWebChat(config))
}

interface WebMessageRow {
  readonly id: number
  readonly bot: number
  readonly text: string
  readonly created_at: number
}

const nowSeconds = Clock.currentTimeMillis.pipe(Effect.map(ms => Math.floor(ms / 1000)))

const rowToMessage = (row: WebMessageRow) => ({
  id: row.id,
  bot: row.bot === 1,
  text: row.text,
  createdAt: row.created_at,
})

const fetched = (message: WebMessage) => ({
  message: String(message.id),
  author: message.bot ? { id: 'bot', name: 'Bot', bot: true } : webOwner,
  text: message.text,
  date: String(message.createdAt),
  attachments: [],
})

const makeWebChat = Effect.fn('WebChat.make')(function* (config: WebChatConfig) {
  const sql = yield* SqlClient.SqlClient
  const messengers = yield* Messengers
  const active = new Set<string>()
  const statuses = new Map<string, AgentStatus>()

  const statusFor = (agentId: string) => {
    const existing = statuses.get(agentId)
    if (existing !== undefined) return existing
    const created: AgentStatus = { working: new Set(), typingUntil: 0 }
    statuses.set(agentId, created)
    return created
  }

  const insertMessage = Effect.fn('WebChat.insertMessage')(
    function* (agentId: string, bot: boolean, text: string) {
      const createdAt = yield* nowSeconds
      const rows = yield* sql<{ readonly id: number }>`
          INSERT INTO web_messages (agent_id, bot, text, created_at)
          VALUES (${agentId}, ${bot ? 1 : 0}, ${text}, ${createdAt})
          RETURNING id
        `
      const row = rows[0]
      if (row === undefined) {
        return yield* storeError('WebChat.insertMessage')(
          new Error('web message id query returned no row'),
        )
      }
      return { id: row.id, createdAt }
    },
    Effect.mapError(storeError('WebChat.insertMessage')),
  )

  const readMessage = Effect.fn('WebChat.readMessage')(
    function* (agentId: string, id: number) {
      const rows = yield* sql<WebMessageRow>`
          SELECT id, bot, text, created_at
          FROM web_messages
          WHERE agent_id = ${agentId} AND id = ${id}
        `
      const row = rows[0]
      return row === undefined ? undefined : rowToMessage(row)
    },
    Effect.mapError(storeError('WebChat.readMessage')),
  )

  const makeMessenger = (agentId: string) => ({
    send: (outbound: Outbound) => {
      if (outbound.files.length !== 0) {
        return Effect.fail(unsupported('the web chat takes text only, not files'))
      }
      if (outbound.target.place.channel !== WEB_NAME) {
        return Effect.fail(unsupported('unknown web chat place'))
      }
      const status = statusFor(agentId)
      status.typingUntil = 0
      return insertMessage(agentId, true, outbound.text).pipe(
        Effect.map(() => ({ createdThread: false, usedThread: false })),
        Effect.mapError(cause => backend(cause)),
      )
    },
    react: (_place: Place, message: string, reaction: Reaction, remove: boolean) => {
      if (reaction.kind === 'emoji') {
        return Effect.fail(unsupported('emoji reactions are not supported'))
      }
      if (reaction.mark === 'working') {
        const status = statusFor(agentId)
        if (remove) status.working.delete(message)
        else status.working.add(message)
        config.notify()
      }
      return Effect.void
    },
    renameThread: () => Effect.void,
    typing: Effect.fn('WebChat.typing')(function* () {
      const now = yield* nowSeconds
      statusFor(agentId).typingUntil = now + TYPING_MS / 1000
      config.notify()
    }),
    direct: () => Effect.succeed(webPlace),
    resolve: () => Effect.undefined,
    message: (_place: Place, id: string) => {
      if (!/^-?\d+$/.test(id)) {
        return Effect.fail(unsupported(`no web message ${id}`))
      }
      const parsed = Number(id)
      if (!Number.isSafeInteger(parsed)) {
        return Effect.fail(unsupported(`no web message ${id}`))
      }
      return Effect.gen(function* () {
        const message = yield* readMessage(agentId, parsed).pipe(
          Effect.mapError(cause => backend(cause)),
        )
        if (message === undefined) return yield* unsupported(`no web message ${id}`)
        return fetched(message)
      })
    },
    history: () => Effect.fail(unsupported('the web chat is already in memory')),
    search: () => Effect.fail(unsupported('the web chat is already in memory')),
    participants: () => Effect.succeed([webOwner]),
    channels: () => Effect.fail(unsupported('channel listing is not supported')),
  })

  const attach = Effect.fn('WebChat.attach')(function* (agentId: string) {
    if (active.has(agentId)) return
    yield* messengers.register(agentId, WEB_NAME, makeMessenger(agentId))
    active.add(agentId)
  })

  const detach = Effect.fn('WebChat.detach')(function* (agentId: string) {
    active.delete(agentId)
    statuses.delete(agentId)
    yield* messengers.unregister(agentId, WEB_NAME)
    config.notify()
  })

  const post = Effect.fn('WebChat.post')(function* (agentId: string, text: string) {
    if (text.trim() === '') {
      return yield* new WebChatError({ message: 'Message is empty' })
    }
    if ([...text].length > WEB_MAX_TEXT) {
      return yield* new WebChatError({
        message: `Message is over ${WEB_MAX_TEXT} characters`,
      })
    }
    if (!active.has(agentId)) {
      return yield* new WebChatError({ message: "The bot isn't running" })
    }
    const inserted = yield* insertMessage(agentId, false, text)
    const id = inserted.id
    const postedAt = yield* nowSeconds
    const date = DateTime.formatIso(DateTime.makeUnsafe(postedAt * 1000))
    yield* messengers.deliverInbound(agentId, WEB_NAME, {
      kind: 'message',
      messenger: WEB_NAME,
      place: webPlace,
      guild: null,
      message: String(id),
      author: webOwner,
      date,
      text,
      quote: null,
      attachments: [],
      mentions: [],
      location: 'web chat',
      earlier: null,
      addressed: true,
      missed: [],
    })
    config.notify()
  })

  const messages = Effect.fn('WebChat.messages')(function* (
    agentId: string,
    before: number | undefined,
    limit: number,
  ) {
    const rows = yield* sql<WebMessageRow>`
        SELECT id, bot, text, created_at
        FROM web_messages
        WHERE agent_id = ${agentId} AND id < ${before ?? Number.MAX_SAFE_INTEGER}
        ORDER BY id DESC
        LIMIT ${limit}
      `.pipe(Effect.mapError(storeError('WebChat.messages')))
    return rows.toReversed().map(rowToMessage)
  })

  const message = Effect.fn('WebChat.message')(function* (agentId: string, id: number) {
    return yield* readMessage(agentId, id)
  })

  const status = Effect.fn('WebChat.status')(function* (agentId: string) {
    const current = statusFor(agentId)
    const now = yield* nowSeconds
    const typingUntil = current.typingUntil > now ? current.typingUntil : undefined
    return { working: current.working.size !== 0, typingUntil }
  })

  return WebChat.of({ attach, detach, post, messages, message, status })
})
