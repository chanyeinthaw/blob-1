import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { problem } from '../shared/services.ts'
import { decodeMeta, localDate, renderInput } from './inputs.ts'
import { escape } from '../shared/encoding.ts'
import { ref, start, type Part, type View } from './tree.ts'
import { timezone } from '../storage/settings.ts'
import type { Kind } from './memory.ts'

interface Row {
  i: number
  kind: Kind
  text: string
  date: string
  meta: string | null
  more: number
}
export const read = Effect.fn('Memory.read')(function* (id: number) {
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* sql<Row>`select * from memory_messages where i=${id}`
  if (!row) return yield* problem('No message ' + id + '.')
  return { ...row, meta: row.meta ? yield* decodeMeta(row.meta) : undefined }
})
export const zoomLeaf = Effect.fn('Memory.zoomLeaf')(function* (id: number, at: number) {
  const m = yield* read(id)
  const chars = Array.from(m.text)
  const page = chars.slice(at, at + 30000).join('')
  const time = localDate(m.date, yield* timezone)
  const body =
    m.kind === 'work' && !m.meta
      ? escape(page)
      : m.kind === 'user' || m.kind === 'work'
        ? renderInput(id, page, m.meta, time)
        : page
  return (
    `${id}+1|${m.kind}: ${body}` +
    (chars.length > at + 30000 ? '\n[more from at=' + (at + 30000) + ']' : '') +
    (m.more ? '\n[continues in message ' + (id + 1) + ']' : '')
  )
})
export const load = Effect.fn('Memory.load')(function* (name: 'chat' | 'seen') {
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* sql<{ batch: number }>`select batch from memory_views where name=${name}`
  const parts =
    yield* sql<Part>`select l,i from memory_view_parts where view=${name} order by start`
  return { batch: !!row?.batch, parts }
})
export const persist = Effect.fn('Memory.persist')(function* (name: string, old: View, next: View) {
  const sql = yield* SqlClient.SqlClient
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
