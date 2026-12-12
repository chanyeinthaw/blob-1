import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import type { ChatMessage } from '@blob-1/contracts'
import { changed, now, problem } from '../shared/services.ts'
import { expandShares } from '../security/secrets.ts'
export const webMessage = Effect.fn('webMessage')(function* (body: string, bot = true) {
  if (!body.trim() || Array.from(body).length > 20000)
    return yield* problem('Message must contain 1–20000 characters')
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* sql<{
    id: number
  }>`insert into web_messages(bot,text,created_at) values(${Number(bot)},${bot ? yield* expandShares(body) : body},${yield* now}) returning id`
  if (!row) return yield* problem('Failed to save message')
  yield* changed('chat')
  return row.id
})
export const webHistory = Effect.fn('webHistory')(function* (
  before = Number.MAX_SAFE_INTEGER,
  limit = 50,
) {
  const sql = yield* SqlClient.SqlClient
  const size = Math.max(1, Math.min(limit, 200))
  const rows = yield* sql<
    Omit<ChatMessage, 'bot'> & { bot: number }
  >`select id,bot,text,created_at createdAt from web_messages where id<${before} order by id desc limit ${size + 1}`
  return {
    messages: rows
      .slice(0, size)
      .toReversed()
      .map(({ id, text, createdAt, bot }) => ({ id, text, createdAt, bot: !!bot })),
    hasMore: rows.length > size,
  }
})
