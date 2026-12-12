import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { changed, now } from '../shared/services.ts'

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
