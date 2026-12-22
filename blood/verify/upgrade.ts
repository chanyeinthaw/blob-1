/** Starts both servers on every database schema in git history, filled with sample rows, and compares the upgrades. */
import { Database } from 'bun:sqlite'
import { cpSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Effect, Layer } from 'effect'
import { BunServices } from '@effect/platform-bun'
import { sqliteLayer } from '@blob-1/storage/sqlite'
import { Random } from './calls.ts'
import { blood, data, dump, show } from './common.ts'

const root = join(import.meta.dir, '../..')
const git = (...args: string[]) => Bun.spawnSync(['git', ...args], { cwd: root }).stdout.toString()

/** Distinct schema contents, oldest first. */
const schemas = [
  ...new Set(
    git('log', '--all', '--reverse', '--no-abbrev', '--format=', '--raw', '--', '*schema.sql')
      .split('\n')
      .filter(line => line.endsWith('schema.sql'))
      .map(line => line.split(/\s+/)[3]!)
      .filter(blob => !/^0+$/.test(blob)),
  ),
]

/** Adds rows wherever the constraints allow. Small pools make most references valid. */
const fill = (db: Database, r: Random) => {
  const tables = db.query<{ name: string; sql: string }, []>("select name,sql from sqlite_schema where type='table' and name not like 'sqlite_%'").all()
  let rows = 0
  for (let round = 0; round < 12; round++)
    for (const table of tables) {
      const columns = db.query<{ name: string; type: string; notnull: number }, []>(`pragma table_info("${table.name}")`).all()
      const values = columns.map(c => {
        if (!c.notnull && r.next() < 0.3) return null
        const allowed = new RegExp(`\\b${c.name}\\s+IN\\s*\\(([^)]*)\\)`, 'i').exec(table.sql)?.[1]
        if (allowed) {
          const pick = r.pick(allowed.split(',').map(s => s.trim()))
          return pick.startsWith("'") ? pick.slice(1, -1) : Number(pick)
        }
        if (c.type === 'INTEGER') return 1 + r.below(4)
        if (c.type === 'BLOB') return new Uint8Array([r.below(4)])
        if (c.type === 'REAL') return r.below(4) / 2
        return r.pick(['worker:a', 'extension:b', 'discord', 'worker-dev', '["/examples/reference-worker/worker.mjs"]', '🎉'])
      })
      try {
        rows += db.query(`insert or ignore into "${table.name}" values(${columns.map(() => '?')})`).run(...(values as any[])).changes
      } catch {
        continue
      }
    }
  return rows
}

const start = {
  ts: (dir: string) =>
    Effect.runPromise(
      Effect.void.pipe(
        Effect.provide(sqliteLayer(dir)),
        Effect.provide(BunServices.layer),
        Effect.scoped,
        Effect.as(true),
        Effect.catchCause(() => Effect.succeed(false)),
      ) as Effect.Effect<boolean>,
    ),
  blood: async (dir: string) => (await Bun.spawn([blood, 'init', join(dir, 'agent.db')], { stderr: 'ignore' }).exited) === 0,
}

const work = join(data, 'upgrade')
rmSync(work, { recursive: true, force: true })
let started = 0
let total = 0
const failures: string[] = []
await Promise.all(
  schemas.map(async (blob, i) => {
    const dir = join(work, String(i))
    for (const side of ['ts', 'blood']) mkdirSync(join(dir, side), { recursive: true })
    const db = new Database(join(dir, 'ts/agent.db'))
    db.exec('pragma foreign_keys=on')
    db.exec(git('cat-file', 'blob', blob))
    const rows = fill(db, new Random(i + 1))
    total += rows
    db.close()
    cpSync(join(dir, 'ts/agent.db'), join(dir, 'blood/agent.db'))
    const ts = await start.ts(join(dir, 'ts'))
    const other = await start.blood(join(dir, 'blood'))
    if (ts) started++
    const [left, right] = [dump(join(dir, 'ts/agent.db')), dump(join(dir, 'blood/agent.db'))]
    if (ts !== other) failures.push(`${i} ${blob.slice(0, 10)}: ts ${ts ? 'starts' : 'fails'}, blood ${other ? 'starts' : 'fails'}`)
    else if (show(left.schema) !== show(right.schema)) failures.push(`${i} ${blob.slice(0, 10)}: schemas differ`)
    else {
      for (const [table, lines] of left.out) if (show(lines) !== show(right.out.get(table))) failures.push(`${i} ${blob.slice(0, 10)}: table ${table} differs`)
      if (right.integrity !== 'ok') failures.push(`${i} ${blob.slice(0, 10)}: ${right.integrity}`)
    }
  }),
)
console.log(`upgrade: ${schemas.length} old schemas, ${total} sample rows, ${started} upgrade in TypeScript, ${failures.length} differences`)
for (const f of failures.slice(0, 15)) console.log('  ' + f)
if (!failures.length) rmSync(work, { recursive: true, force: true })
process.exit(failures.length ? 1 : 0)
