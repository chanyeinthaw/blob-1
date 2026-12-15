import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import type { Part, View, MemoryRow } from '../memory.ts'
const start = (p: Part) => p.i * 2 ** p.l
const ref = (p: Part) => p.l + ':' + p.i
export const memoryStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const load = Effect.fn('Memory.load')(function* (name: 'chat' | 'seen') {
    const [row] = yield* sql<{ batch: number }>`select batch from memory_views where name=${name}`
    const parts =
      yield* sql<Part>`select l,i from memory_view_parts where view=${name} order by start`
    return { batch: !!row?.batch, parts }
  })
  const persist = Effect.fn('Memory.persist')(function* (name: string, old: View, next: View) {
    const before = new Set(old.parts.map(ref)),
      after = new Set(next.parts.map(ref))
    yield* sql`insert or replace into memory_views values(${name},${Number(next.batch)})`
    for (const p of old.parts)
      if (!after.has(ref(p)))
        yield* sql`delete from memory_view_parts where view=${name} and start=${start(p)}`
    for (const p of next.parts)
      if (!before.has(ref(p)))
        yield* sql`insert into memory_view_parts values(${name},${start(p)},${p.l},${p.i})`
  })

  return {
    load,
    persist,
    transaction: sql.withTransaction,
    count: sql<{ n: number }>`select count(*) n from memory_messages`.pipe(
      Effect.map(rows => rows[0]?.n ?? 0),
    ),
    nodes: sql<Part & { text: string }>`select l,i,text from memory_nodes`,
    message: (id: number) =>
      sql<MemoryRow>`select * from memory_messages where i=${id}`.pipe(Effect.map(rows => rows[0])),
    cursor: (destination: number) =>
      sql<{
        message: string
      }>`select message from messenger_cursors where destination=${destination}`.pipe(
        Effect.map(rows => rows[0]?.message),
      ),
    advanceCursor: (destination: number, message: string) =>
      sql`insert or replace into messenger_cursors values(${destination},${message})`.pipe(
        Effect.asVoid,
      ),
    insertNode: (p: Part, text: string, size: number) =>
      sql`insert into memory_nodes values(${p.l},${p.i},${text},${size})`.pipe(Effect.asVoid),
    insertMessage: (m: MemoryRow) =>
      sql`insert into memory_messages values(${m.i},${m.kind},${m.text},${m.size},${m.date},${m.more},${m.meta})`.pipe(
        Effect.asVoid,
      ),
  }
})
