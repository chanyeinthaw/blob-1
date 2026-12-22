/**
 * Compares both servers on a copy of a real database: `… | bun verify/real.ts --db=COPY`, with the app key on stdin.
 * It never prints stored text, only function names and counts.
 */
import { Database } from 'bun:sqlite'
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Clock, Effect, Layer } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { BunCrypto, BunServices } from '@effect/platform-bun'
import { calendar, scheduleOperations } from '@blob-1/automation/schedule'
import { Settings } from '@blob-1/shared'
import { skillOperations } from '@blob-1/skills'
import { sqliteLayer } from '@blob-1/storage/sqlite'
import { dropHalfEmoji, dump, show } from './common.ts'
import { bloodSide, runBlood, runTypeScript, runTypeScriptMemory, typescript, type PlannedCall } from './sides.ts'

const source = process.argv.find(a => a.startsWith('--db='))?.slice(5)
if (!source) throw new Error('Usage: bun verify/real.ts --db=COPY < app key')
const key = (await Bun.stdin.text()).trim()
/** `mkdtemp` makes a folder only this user can read. */
const work = mkdtempSync(join(tmpdir(), 'blob-1-real-'))
const [ts, blood] = [join(work, 'ts'), join(work, 'blood')]
for (const dir of [ts, blood]) {
  mkdirSync(dir)
  cpSync(source, join(dir, 'agent.db'))
}
let failed = 0
const check = (what: string, passed: boolean) => {
  if (!passed) failed++
  if (!passed) console.log('  FAILED ' + what)
}

const compareTables = (when: string) => {
  const [left, right] = [dump(join(ts, 'agent.db')), dump(join(blood, 'agent.db'))]
  let rows = 0
  for (const [table, lines] of left.out) {
    rows += lines.length
    check(`${when}: table ${table}`, show(lines) === show(right.out.get(table)))
  }
  check(`${when}: schema`, show(left.schema) === show(right.schema))
  check(`${when}: integrity`, right.integrity === 'ok')
  console.log(`${when}: compared ${rows} rows in ${left.out.size} tables`)
}

/** Every read, called with the ids that exist. */
const reads = (): PlannedCall[] => {
  const db = new Database(join(ts, 'agent.db'), { readonly: true })
  const list: PlannedCall[] = []
  const add = (fn: string, ...args: any[]) => list.push({ fn, args })
  const each = (sql: string, run: (...row: any[]) => void) => {
    for (const row of db.query(sql).values()) run(...row.map(v => (v instanceof Uint8Array ? { hex: Buffer.from(v).toString('hex') } : v)))
  }
  const now = Math.floor(Date.now() / 1000)
  for (const fn of 'secrets.list secrets.password secrets.initialized automation.pendingChannels automation.schedules automation.checkin automation.watches extensions.list extensions.startup models.providers models.slots models.catalog models.listProviders mcp.list messenger.unreadMainChatCount messenger.inboxThreads messenger.doneThreads messenger.unreadThreadCount messenger.latestBotNotification messenger.getVapid messenger.listPushSubscriptions messenger.getPushInactiveTimeout messenger.unreadInboxCount memory.count memory.nodes sessions.choices skills.managed skills.modes skills.list backup.status backup.builtinExtensionIds settings.general'.split(' ')) add(fn)
  for (const kind of ['chat', 'seen']) add('memory.load', kind)
  for (const [table, field] of [['providers', 'api_key'], ['secrets', 'value'], ['mcp_servers', 'env'], ['mcp_servers', 'headers'], ['mcp_tokens', 'credentials'], ['mcp_tokens', 'registration'], ['mcp_oauth_states', 'state'], ['backup_config', 'secret_access_key'], ['messenger_tokens', 'token']]) add('secrets.sealedRows', field, table)
  each('select name from secrets', n => (add('secrets.get', n), add('extensions.secretExists', n)))
  each('select hash from web_sessions', h => add('secrets.session', h, now))
  each('select id from extensions', id => {
    for (const fn of ['httpEnabled', 'allowedSecrets', 'byId']) add('extensions.' + fn, id)
    add('extensions.entries', id, '')
  })
  each('select extension_id,key from extension_kv', (id, k) => add('extensions.get', id, k))
  each('select provider,id from models', (p, m) => add('models.acceptsImages', p, m))
  each('select id from mcp_servers', id => {
    for (const fn of ['serverUrl', 'token', 'registration']) add('mcp.' + fn, id)
  })
  each('select id from destinations', id => add('messenger.resolve', id))
  each('select id from web_messages', id => {
    for (const fn of ['chatMessage', 'message', 'inboxItem', 'threadReplyCount', 'threadMaxId', 'readCursor', 'unreadThreadById', 'threads']) add('messenger.' + fn, id)
    add('messenger.history', id, 20)
    add('messenger.threadHistory', id, 1e9, 50)
    add('messenger.inbox', id, 20)
    add('messenger.doneInbox', id, 20)
  })
  for (const word of ['deploy', 'the', 'error', 'မ', '%', 'PR']) for (const fn of ['searchInboxThreads', 'searchInboxNotify', 'searchAll', 'searchMain']) add('messenger.' + fn, word, 50)
  each('select i from memory_messages', i => add('memory.message', i))
  each(`select substr(id,6) from sessions where id glob 'task:*'`, n => {
    for (const fn of ['history', 'transcript', 'choice', 'usage']) add('sessions.' + fn, n)
  })
  each('select name from skills', n => add('skills.files', n))
  for (const days of [0, 1, 7, 30, 90, 365]) add('settings.usage', days, now)
  for (const n of [1, 20, 100, 500]) add('settings.conversation', n)
  each('select id from inbox_batches', id => add('events.inboxBatch', String(id)))
  add('events.pins', now)
  db.close()
  return list
}

try {
  await Promise.all([runTypeScript(ts, []), runBlood(blood, [])])
  compareTables('after startup')

  const list = reads()
  const left = await runTypeScript(ts, list)
  const right = await runBlood(blood, list)
  const bad = new Map<string, number>()
  let empty = 0
  list.forEach((c, i) => {
    if ('error' in left[i]) bad.set(c.fn + ' (TypeScript fails too)', (bad.get(c.fn) ?? 0) + 1)
    if (left[i].ok === null || left[i].ok?.length === 0) empty++
    if (dropHalfEmoji(show(left[i])) !== show(right[i])) bad.set(c.fn, (bad.get(c.fn) ?? 0) + 1)
  })
  for (const [fn, n] of bad) check(`${fn}: ${n} replies`, false)
  console.log(`reads: ${list.length} calls to ${new Set(list.map(c => c.fn)).size} functions, ${empty} empty replies`)

  /** What the agent reads, and every summary opened down to its messages. */
  const total = new Database(join(ts, 'agent.db'), { readonly: true }).query<{ n: number }, []>('select count(*) n from memory_messages').get()!.n
  const memory: PlannedCall[] = ['open', 'settle'].map(fn => ({ fn, args: [] }))
  for (let n = 1; n <= total; n *= 2) for (let i = 0; i + n <= total; i += n * Math.max(1, Math.floor(total / n / 1500))) memory.push({ fn: 'zoom', args: [i, n, 0] })
  const shown = await runTypeScriptMemory(ts, memory, 0)
  const opened = await runBlood(blood, memory.map(c => ({ fn: 'mem.' + c.fn, args: c.args })), 'memory')
  opened.forEach((reply, i) =>
    check(`memory.${memory[i]!.fn}(${memory[i]!.args})`, 'ok' in reply && show(reply) === dropHalfEmoji(show(shown[i]))),
  )
  console.log(`memory: ${total} messages, a ${shown[1].ok.length}-character view and ${memory.length - 2} zooms`)
  compareTables('after memory')

  /** The calendar and every installed skill, at one fixed moment. */
  const at = Math.floor(Date.now() / 1000)
  const names = new Database(join(ts, 'agent.db'), { readonly: true }).query<{ name: string }, []>('select name from skills').all().map(x => x.name)
  const page: PlannedCall[] = [
    { fn: 'auto.clock', args: [at] },
    { fn: 'auto.calendar', args: [] },
    ...[0, 7, 30, 90].map(days => ({ fn: 'auto.occurrences', args: [at + days * 86400, at + (days + 30) * 86400] })),
    ...names.map(name => ({ fn: 'skill.read', args: [name] })),
  ]
  const expected = await Effect.runPromise(
    Effect.gen(function* () {
      const [o, k] = [yield* scheduleOperations, yield* skillOperations]
      const run: Record<string, (...a: any[]) => Effect.Effect<any, any, any>> = {
        'auto.clock': () => Effect.succeed(null),
        'auto.calendar': () => calendar,
        'auto.occurrences': (from, to) => o.schedulesOccurrences({ from, to }),
        'skill.read': name => k.read({ name }),
      }
      const clock = yield* Clock.Clock
      const fixed = Object.assign(Object.create(clock), { currentTimeMillis: Effect.succeed(at * 1000), currentTimeMillisUnsafe: () => at * 1000 })
      return yield* Effect.forEach(page, ({ fn, args }) => run[fn]!(...args).pipe(Effect.map(ok => ({ ok })), Effect.provideService(Clock.Clock, fixed)))
    }).pipe(
      Effect.provide(Layer.mergeAll(sqliteLayer(ts), BunServices.layer, BunCrypto.layer, FetchHttpClient.layer, Layer.succeed(Settings, { dataDir: ts, workspace: ts, skillsDir: join(ts, 'none'), publicUrl: null, extensionUrl: '' }))),
      Effect.scoped,
    ) as Effect.Effect<any[]>,
  )
  const got = await runBlood(blood, page, 'storage')
  got.forEach((reply, i) => check(`${page[i]!.fn} (${i})`, show(reply).replaceAll(blood, 'DIR') === show(expected[i]).replaceAll(ts, 'DIR')))
  console.log(`calendar: ${expected[1].ok.schedules.length} schedules, ${expected.slice(2, 6).reduce((n, x) => n + x.ok.occurrences.length, 0)} upcoming runs; skills: ${names.length}`)

  if (key) {
    const [a, b] = [typescript(ts), bloodSide(blood)]
    for (const side of [a, b]) check(`${side.name} unlocks`, 'ok' in (await side.call('unlock', key, null, false)))
    const sealed = (dir: string) => {
      const db = new Database(join(dir, 'agent.db'), { readonly: true })
      const found: string[] = []
      for (const { name } of db.query<{ name: string }, []>("select name from sqlite_schema where type='table'").all())
        for (const row of db.query<Record<string, unknown>, []>(`select * from "${name}"`).all())
          for (const v of Object.values(row)) if (typeof v === 'string' && v.startsWith('enc:v1:')) found.push(v)
      db.close()
      return found
    }
    const before = sealed(blood)
    const plain: string[] = []
    for (const value of before) {
      const [x, y] = [await a.call('open', value), await b.call('open', value)]
      check('a secret opens on both sides', 'ok' in x && show(x) === show(y))
      if ('ok' in x) plain.push(x.ok)
    }
    const fresh = Bun.randomUUIDv7()
    check('Blood changes the key', show(await b.call('rekey', key, fresh)) === show({ ok: before.length }))
    await b.close()
    const c = typescript(blood)
    check('TypeScript unlocks with the new key', 'ok' in (await c.call('unlock', fresh, null, false)))
    const after = sealed(blood)
    for (const [i, value] of after.entries()) check('a re-encrypted secret opens in TypeScript', show(await c.call('open', value)) === show({ ok: plain[i] }))
    await Promise.all([a.close(), c.close()])
    console.log(`vault: ${before.length} encrypted values opened on both sides, re-encrypted by Blood and opened by TypeScript`)
  }
  console.log(failed ? `real: ${failed} FAILED` : 'real: everything matches')
} finally {
  rmSync(work, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
