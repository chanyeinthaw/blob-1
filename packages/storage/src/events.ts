import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { changed, now } from '@blob-1/shared'

export const event = Effect.fn('event')(function* (
  source: string,
  name: string,
  payload: string,
  reply: string | null = null,
) {
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* sql<{
    event_id: number
  }>`insert into pending_events(source,name,for_token,payload,created_at) values(${source},${name},${reply},${payload},${yield* now}) returning id event_id`
  yield* changed('events')
  return row
})

export interface EventRow {
  id: number
  source: string
  name: string
  payload: string
  for_token: string | null
}
export const pendingEvents = Effect.fn('Events.pending')(function* (queuedId: number) {
  const sql = yield* SqlClient.SqlClient
  return yield* sql<EventRow>`select * from pending_events where id>${queuedId} order by id`
})
export const consumeEvent = Effect.fn('Events.consume')(function* (id: number) {
  const sql = yield* SqlClient.SqlClient
  yield* sql`delete from pending_events where id=${id}`
})
export const inboxBatch = Effect.fn('Events.batch')(function* (id: string) {
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* sql<{ messages: string }>`select messages from inbox_batches where id=${id}`
  return row?.messages ?? 'Unknown inbox batch'
})
