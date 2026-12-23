/** What every comparison needs: the Blood tool, a scratch folder, and comparable output. */
import { Database } from 'bun:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const blood = join(import.meta.dir, '../apps/verify/bin/verify')
export const data = join(tmpdir(), 'blob-1-verify')

/** Object keys in one order, so only values matter. */
const canonical = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === 'object'
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canonical(x)]))
      : v
export const show = (v: unknown) => JSON.stringify(canonical(v))
/** JavaScript can cut an emoji in half. Blood strings are valid UTF-8, so the port drops the broken half. */
export const dropHalfEmoji = (json: string) => json.replace(/(?<!\\)\\ud[89ab][0-9a-f]{2}(?!\\ud[c-f])/g, '')

export const dump = (file: string) => {
  const db = new Database(file, { readonly: true })
  const tables = db.query<{ name: string }, []>("select name from sqlite_schema where type='table' and name not like 'sqlite_%' order by name").all()
  const out = new Map<string, string[]>()
  for (const { name } of tables)
    out.set(name, db.query(`select * from "${name}"`).all().map(row => JSON.stringify(row, (_, v) => (v instanceof Uint8Array ? Buffer.from(v).toString('hex') : v))).sort())
  const schema = db.query<{ sql: string }, []>('select sql from sqlite_schema where sql is not null order by name').all().map(r => r.sql)
  const integrity = db.query<{ integrity_check: string }, []>('pragma integrity_check').get()?.integrity_check
  db.close()
  return { out, schema, integrity }
}
