import { Effect } from 'effect'
import { MemoryStore } from '@blob-1/storage/memory'
import { problem } from '@blob-1/shared'
import { decodeMeta, localDate, renderInput } from './inputs.ts'
import { escape } from '@blob-1/shared/encoding'
import { timezone } from '@blob-1/storage'

export const read = Effect.fn('Memory.read')(function* (id: number) {
  const row = yield* (yield* MemoryStore).message(id)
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
