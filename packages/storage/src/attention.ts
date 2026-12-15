import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { now } from '@blob-1/shared'

export interface DeferredItem {
  readonly id: number
  readonly text: string
  readonly reference: string | null
  readonly created_at: number
}

export const attentionStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return {
    set: (instruction: string, until: number | null) =>
      sql`insert or replace into attention values(1, ${instruction}, ${until})`,
    clear: () => sql`delete from attention`,
    defer: (text: string, reference: string | null, created: number) =>
      sql<{
        id: number
      }>`insert into deferred_items(text,reference,created_at) values(${text},${reference},${created}) returning id`,
    list: (ids: readonly number[], after: number) =>
      ids.length
        ? sql<DeferredItem>`select * from deferred_items where id in ${sql.in(ids)} order by id`
        : sql<DeferredItem>`select * from deferred_items where id > ${after} order by id limit 20`,
    dismiss: (ids: readonly number[]) =>
      sql.withTransaction(
        Effect.gen(function* () {
          const removed = yield* sql<{
            id: number
          }>`delete from deferred_items where id in ${sql.in(ids)} returning id`
          if (removed.length) yield* sql`delete from attention_summary`
          return removed
        }),
      ),
    snapshot: Effect.gen(function* () {
      const [policy] = yield* sql<{
        instruction: string
        until: number | null
      }>`select * from attention where until is null or until > ${yield* now}`
      const [summary] = yield* sql<{
        through_id: number
        text: string
      }>`select * from attention_summary`
      const [total] = yield* sql<{ count: number }>`select count(*) as count from deferred_items`
      const items =
        yield* sql<DeferredItem>`select * from deferred_items where id > ${summary?.through_id ?? 0} order by id`
      return { policy, summary, count: total?.count ?? 0, items }
    }),
    cache: (through: number, text: string) =>
      sql`insert or replace into attention_summary values(1,${through},${text})`,
  }
})
