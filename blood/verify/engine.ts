/**
 * Appends the same messages to both live memories, lets them summarize, then compares what the agent reads.
 * `--parallel=1` adds messages of several pages, which Blood summarizes on sixteen threads. Views then depend on
 * which finishes first, on both sides, so that mode compares only the stored messages and summaries.
 */
import { cpSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Database } from 'bun:sqlite'
import { Random } from './calls.ts'
import { data, dropHalfEmoji, dump, show } from './common.ts'
import { fake } from './fake.ts'
import { runBlood, runTypeScript, runTypeScriptMemory, type PlannedCall } from './sides.ts'

const args = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')))
const seed = Number(args.seed ?? 1)
const parallel = !!args.parallel
fake.blind = parallel
const r = new Random(seed)
const work = join(data, (parallel ? 'parallel-' : 'engine-') + seed)
rmSync(work, { recursive: true, force: true })
for (const side of ['ts', 'blood']) mkdirSync(join(work, side), { recursive: true })

await runTypeScript(join(work, 'ts'), ['1', '2'].map(c => ({ fn: 'messenger.destination', args: ['discord', c, '', 0] })))
{
  const db = new Database(join(work, 'ts/agent.db'))
  db.exec('pragma wal_checkpoint(truncate)')
  db.close()
}
cpSync(join(work, 'ts/agent.db'), join(work, 'blood/agent.db'))

const words = ['deploy the server', 'မင်္ဂလာပါ', '🎉', 'line\n', 'cbk_' + 'a'.repeat(43), '<b>&', 'ok', 'fix '.repeat(40)]
const text = () => Array.from({ length: r.pick([1, 3, 12, 40]) }, () => r.pick(words)).join(' ')
let message = 990
const meta = () => {
  if (r.next() < 0.5) return null
  message += r.below(4)
  const missed = Array.from({ length: r.below(14) }, (_, i) => ({ author: { name: 'B', id: '2' }, message: String(message - i), text: 'm' + i, date: 'd' })).reverse()
  return JSON.stringify({ type: 'message', messenger: 'discord', author: { name: 'A', id: '1' }, where: '#x', message: String(message), to: 1 + r.below(2), ordered: r.next() < 0.8, missed })
}
const count = Number(args.count ?? 150)
const list: PlannedCall[] = [{ fn: 'open', args: [] }]
for (let i = 0; i < count; i++) {
  const kind = r.pick(['user', 'user', 'assistant', 'tool', 'echo', 'work'])
  list.push({ fn: 'append', args: [kind, parallel && r.next() < 0.1 ? 'long line\n'.repeat(7000) : text(), kind === 'user' ? meta() : null] })
  /** `settle` leaves larger summaries running. Waiting for those too makes both sides see the same views. */
  if (!parallel) list.push({ fn: 'idle', args: [] })
  list.push({ fn: 'settle', args: [] })
  if (r.next() < 0.3) list.push({ fn: 'zoom', args: [r.below(i + 2), r.pick([1, 1, 2, 4, 3]), r.pick([0, 0, 5])] })
}
list.push({ fn: 'idle', args: [] })
for (let n = 1; n < count; n *= 2) for (let i = 0; i + n <= count; i += n * 7) list.push({ fn: 'zoom', args: [i, n, 0] })

const ts = await runTypeScriptMemory(join(work, 'ts'), list, parallel ? 100 : 1)
const started = performance.now()
const blood = await runBlood(join(work, 'blood'), list.map(c => ({ fn: 'mem.' + c.fn, args: c.args })), 'memory', parallel ? 'parallel' : '')
const took = performance.now() - started

/** Messages are stamped with the current time, which differs between the runs. */
const timeless = (json: string) => dropHalfEmoji(json).replace(/ time=\\"[^"]*\\"/g, '')
const failures = list.flatMap((c, i) => {
  if (parallel && c.fn !== 'append') return []
  const [a, b] = [timeless(show(ts[i])), timeless(show(blood[i]))]
  if (a === b) return []
  let at = 0
  while (a[at] === b[at]) at++
  return [`#${i} ${c.fn}(${JSON.stringify(c.args).slice(0, 90)})\n    ts    …${a.slice(Math.max(0, at - 60), at + 120)}\n    blood …${b.slice(Math.max(0, at - 60), at + 120)}`]
})
for (const side of ['ts', 'blood']) {
  const db = new Database(join(work, side, 'agent.db'))
  db.exec("update memory_messages set date='-'")
  db.close()
}
const [left, right] = [dump(join(work, 'ts/agent.db')), dump(join(work, 'blood/agent.db'))]
let rows = 0
for (const [table, lines] of left.out) {
  if (parallel && /view/.test(table)) continue
  rows += lines.length
  if (show(lines.map(l => JSON.parse(l)).map(o => ({ ...o, meta: o.meta ? JSON.parse(o.meta) : null }))) !== show(right.out.get(table)!.map(l => JSON.parse(l)).map(o => ({ ...o, meta: o.meta ? JSON.parse(o.meta) : null }))))
    failures.push(`table ${table} differs (${lines.length} vs ${right.out.get(table)?.length} rows)`)
}
console.log(`engine ${seed}${parallel ? ' parallel' : ''}: ${list.length} calls, ${rows} rows, Blood took ${Math.round(took)} ms, ${failures.length} differences`)
for (const f of failures.slice(0, Number(args.show ?? 5))) console.log('  ' + f)
if (!failures.length && !args.keep) rmSync(work, { recursive: true, force: true })
process.exit(failures.length ? 1 : 0)
