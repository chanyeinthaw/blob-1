/** Runs random storage calls through the TypeScript and Blood code, then compares replies and tables. */
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Clock, Effect, Layer, PubSub } from 'effect'
import { BunServices } from '@effect/platform-bun'
import { Changes } from '@blob-1/shared'
import { sqliteLayer } from '@blob-1/storage/sqlite'
import { calls, makers, Random } from './calls.ts'
import { blood, data, dropHalfEmoji, dump, show } from './common.ts'

const args = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')))
const seed = Number(args.seed ?? 1)
const count = Number(args.count ?? 3000)
const source: string | undefined = args.db
const work = join(data, 'storage-' + seed)

const plan = () => {
  const r = new Random(seed)
  const m = makers(r)
  const weighted = Object.entries(calls).flatMap(([name, c]) => Array(Math.max(1, Math.round((c.weight ?? 1) * 5))).fill(name) as string[])
  return Array.from({ length: count }, () => {
    const name = r.pick(weighted)
    return { fn: name, args: calls[name]!.args(m) }
  })
}

const runTypeScript = (dir: string, list: ReturnType<typeof plan>) =>
  Effect.gen(function* () {
    const clock = yield* Clock.Clock
    return yield* Effect.forEach(list, ({ fn, args }) => {
      const call = calls[fn]!
      const fixed = call.now ? Object.assign(Object.create(clock), { currentTimeMillis: Effect.succeed(call.now(args) * 1000), currentTimeMillisUnsafe: () => call.now!(args) * 1000 }) : clock
      return call.run(...args).pipe(
        Effect.map(ok => ({ ok })),
        Effect.catch((e: any) => Effect.succeed({ error: e._tag === 'Problem' ? e.message : 'sql', status: e.status ?? 0, ...(args.errors && { cause: String(e.reason?.cause ?? e.cause ?? e) }) })),
        Effect.provideService(Clock.Clock, fixed as any),
      )
    })
  }).pipe(
    Effect.provide(Layer.mergeAll(sqliteLayer(dir), Layer.effect(Changes, PubSub.sliding<string>(16)))),
    Effect.provide(BunServices.layer),
    Effect.scoped,
  )

const runBlood = (dir: string, list: ReturnType<typeof plan>) => {
  const p = Bun.spawnSync([blood, 'storage', join(dir, 'agent.db')], {
    stdin: Buffer.from(list.map(c => JSON.stringify(c)).join('\n') + '\n'),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  if (p.exitCode !== 0) throw new Error('Blood exited with ' + p.exitCode + ': ' + p.stderr.toString().slice(-600))
  return p.stdout.toString().trimEnd().split('\n').map(line => JSON.parse(line))
}

rmSync(work, { recursive: true, force: true })
for (const side of ['ts', 'blood']) {
  mkdirSync(join(work, side), { recursive: true })
  if (source) for (const s of ['', '-wal']) if (existsSync(source + s)) cpSync(source + s, join(work, side, 'agent.db' + s))
}
const list = plan()
const ts = (await Effect.runPromise(runTypeScript(join(work, 'ts'), list) as Effect.Effect<any[]>)) as any[]
const other = runBlood(join(work, 'blood'), list)

const failures: string[] = []
const seen = new Map<string, { ok: number; error: number }>()
list.forEach((c, i) => {
  const a = dropHalfEmoji(show(ts[i]))
  const b = show(other[i])
  const s = seen.get(c.fn) ?? { ok: 0, error: 0 }
  s['error' in ts[i] ? 'error' : 'ok']++
  seen.set(c.fn, s)
  if (a !== b) failures.push(`#${i} ${c.fn}(${JSON.stringify(c.args).slice(0, 200)})\n    ts    ${a.slice(0, 400)}\n    blood ${b.slice(0, 400)}`)
})
const left = dump(join(work, 'ts/agent.db'))
const right = dump(join(work, 'blood/agent.db'))
if (show(left.schema) !== show(right.schema)) failures.push('schemas differ')
if (right.integrity !== 'ok') failures.push('Blood database fails integrity_check: ' + right.integrity)
let rows = 0
for (const [table, lines] of left.out) {
  rows += lines.length
  if (show(lines) !== show(right.out.get(table))) failures.push(`table ${table} differs (${lines.length} vs ${right.out.get(table)?.length} rows)`)
}
if (args.errors) for (const [i, c] of list.entries()) if ('error' in ts[i] && !seen.get(c.fn)?.ok) console.log('  error', c.fn, JSON.stringify(c.args).slice(0, 120), ts[i].error, ts[i].cause)
const never = Object.keys(calls).filter(n => !seen.get(n)?.ok)
console.log(`seed ${seed}: ${list.length} calls over ${seen.size} functions, ${rows} final rows, ${failures.length} differences` + (never.length ? `\n  never succeeded: ${never.join(', ')}` : ''))
for (const f of failures.slice(0, Number(args.show ?? 12))) console.log('  ' + f)
if (!failures.length) rmSync(work, { recursive: true, force: true })
process.exit(failures.length ? 1 : 0)
