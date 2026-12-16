import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { now } from '@blob-1/shared'

export interface Pin {
  readonly id: number
  readonly text: string
  readonly until: number | null
}

export const pinnedStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return {
    add: (text: string, until: number | null) =>
      sql<Pin>`insert into pinned(text,until) values(${text},${until}) returning id,text,until`,
    remove: (ids: readonly number[]) =>
      sql<{ id: number }>`delete from pinned where id in ${sql.in(ids)} returning id`,
    active: Effect.gen(function* () {
      const at = yield* now
      yield* sql`delete from pinned where until is not null and until <= ${at}`
      return yield* sql<Pin>`select id,text,until from pinned order by id`
    }),
  }
})
