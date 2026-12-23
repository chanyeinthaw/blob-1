/** Compares cron times, the calendar, the automation tools and the scheduler, at the same fixed times. */
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Clock, Effect, Layer, Logger, PubSub } from 'effect'
import { BunCrypto, BunServices } from '@effect/platform-bun'
import { SqlClient } from 'effect/sql'
import { automation, scheduler } from '@blob-1/automation'
import { calendar, nextCheckin, nextCron, scheduleOperations } from '@blob-1/automation/schedule'
import { Language } from '@blob-1/llm'
import { Actions, Changes } from '@blob-1/shared'
import { sqliteLayer } from '@blob-1/storage/sqlite'
import { Random } from './calls.ts'
import { data, dump, show } from './common.ts'
import { fakeAnswer, takeRequests } from './fake.ts'
import { runBlood, type PlannedCall } from './sides.ts'

const args = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')))
const seed = Number(args.seed ?? 1)
const r = new Random(seed)
const maybe = <T>(p: number, make: () => T) => (r.next() < p ? make() : undefined)
const work = join(data, 'automation-' + seed)
rmSync(work, { recursive: true, force: true })
for (const side of ['ts', 'blood']) mkdirSync(join(work, side), { recursive: true })

/** No zone whose rules changed recently: Bun and the system carry different versions of the time zone data. */
const zones = ['UTC', 'Asia/Tokyo', 'America/New_York', 'Europe/London', 'Australia/Lord_Howe', 'America/St_Johns', 'Asia/Yangon', 'Asia/Kathmandu', 'America/Sao_Paulo', 'Pacific/Apia']
/** Clock changes in 2026 and 2027, where cron is most likely to go wrong. */
const changes = [1772953200, 1793512800, 1774746000, 1792890000, 1775314800, 1791043200, 1775316600, 1791042300]
const moment = () => (r.next() < 0.5 ? r.pick(changes) + r.pick([r.below(2 * 86400) - 86400, r.below(7200) - 3600]) : 1.76e9 + r.below(9e7))
const field = (min: number, max: number, names: string[] = []) => {
  const value = () => (names.length && r.next() < 0.3 ? r.pick(names) : String(min + r.below(max - min + 1)))
  const item = () =>
    r.pick<() => string>([() => '*', () => value(), () => value(), () => '*/' + (1 + r.below(max)), () => value() + '-' + value(), () => value() + '/' + (1 + r.below(9)), () => value() + '-' + value() + '/' + (1 + r.below(5))])()
  return r.next() < 0.45 ? '*' : Array.from({ length: 1 + (r.next() < 0.3 ? r.below(3) : 0) }, item).join(',')
}
/** Jobs in the hours when clocks change. */
const nightly = () => `${field(0, 59)} ${r.pick(['1', '2', '3', '1-3', '*', '0,2', '2,3'])} * * ${r.pick(['*', '*', 'sun', '0-3'])}`
const cron = () => {
  if (r.next() < 0.4) return nightly()
  if (r.next() < 0.06) return r.pick(['', '* * * *', '60 * * * *', '*/0 * * * *', 'a b c d e', '1-x * * * *', '5-1 * * * *', '@daily', '0 0 30 2 *', '* * * * 8', '-1 * * * *', '1.5 * * * *', '*/99 * * * *'])
  const parts = [field(0, 59), field(0, 23), field(1, 31), field(1, 12, ['jan', 'FEB', 'dec']), field(0, 7, ['sun', 'Mon', 'fri'])]
  if (r.next() < 0.25) parts.unshift(field(0, 59))
  return parts.join(r.pick([' ', ' ', '  ', '\t']))
}
const pad = (n: number) => String(n).padStart(2, '0')
const local = () =>
  r.next() < 0.1
    ? r.pick(['', 'tomorrow', '2026-02-30T10:00', '2026-13-01T10:00', '2026-03-08T02:30', '2026-03-08T02:30:15', '2026-11-01T01:30', '2026-10-04T02:15', '2026-05-05 10:00', '2026-05-05T25:00'])
    : `202${6 + r.below(2)}-${pad(1 + r.below(12))}-${pad(1 + r.below(28))}T${pad(r.below(24))}:${pad(r.below(60))}` + (maybe(0.2, () => ':' + pad(r.below(60))) ?? '')
const week = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const checkin = () => ({ every: r.pick([60, 300, 1800, 3600, 5400, 86400]), days: week.filter(() => r.next() < 0.6), startHour: r.pick([0, 6, 9, 22]), endHour: r.pick([24, 18, 9, 23]), discordInbox: r.next() < 0.5 })
const text = () => r.pick(['water <plants>', 'deploy', 'မနက်ဖြန်', ' ', '', 'a & b'])
const tool = () =>
  r.pick<() => [string, unknown]>([
    () => ['settings', { action: r.pick(['show', 'checkin_show', 'checkin_off', 'status', 'nope']), since_hours: maybe(0.5, () => r.pick([1, 24, 25, 720])) }],
    () => ['settings', { action: r.pick(['set_timezone', 'set_auto_respond']), timezone: 'UTC', enabled: true }],
    () => ['settings', { action: 'checkin_set', every: r.pick([undefined, 600, 900.5, 100, '90m', '2h', '45', '1000s', 'x', '-5m', ' 10m', '+20m']), days: r.pick([undefined, 'daily', 'weekdays', 'mon,fri', '', 5]), hours: r.pick([undefined, '9-17', ' 9 - 17', '9', '-', 'a-b', '', '1-2-3', '9.5-17']), discord_inbox: r.pick([undefined, null, true, false, 0]) }],
    () => ['schedule', { action: r.pick(['add', 'add', 'remove', 'list', 'x']), text: r.pick([undefined, text(), 5]), cron: r.pick([undefined, null, '* * * * *', '']), at: r.pick([undefined, null, '2026-05-05T10:00']), tz: r.pick([undefined, null, 'UTC']), id: 's1' }],
    () => ['watch', { action: r.pick(['add', 'remove', 'list', 'x']), text: r.pick([undefined, text()]), until: r.pick([undefined, null, '2026-05-05T10:00']), id: 'w1' }],
    () => ['other', {}],
  ])()

const list: PlannedCall[] = []
const add = (fn: string, ...a: any[]) => list.push({ fn, args: JSON.parse(JSON.stringify(a)) })
let now = moment()
add('clock', now)
for (let i = 0; i < Number(args.count ?? 400); i++)
  r.pick<() => void>([
    () => add('nextCron', cron(), r.pick(zones), moment()),
    () => add('nextCron', cron(), r.pick(zones), moment()),
    () => add('nextCron', cron(), r.pick(zones), moment()),
    () => add('nextCheckin', checkin(), r.pick(zones), moment()),
    () => add('calendar'),
    () => add('addSchedule', text(), 'cron', cron(), r.pick([null, '', ...zones, 'No/Where'])),
    () => add('addSchedule', text(), 'at', local(), r.pick([null, ...zones])),
    () => add('addWatch', text(), r.pick([null, '', local()])),
    () => add('setCheckin', checkin()),
    () => add('occurrences', now - r.below(9e5), now + r.below(3e6)),
    () => add('tool', ...tool().map((x, i) => (i ? JSON.stringify(x) : x))),
    () => {
      const previous = now
      now += r.pick([1, 60, 1800, 7200, 86400, 4e6])
      add('clock', now)
      add('tick', previous)
    },
  ])()

let at = 0
/** Queued inbox messages, a time zone and a main model, the same on both sides. */
const setup = [
  "insert into providers values('p','openai-completions','http://x',null)",
  "insert into models(provider,id) values('p','m')",
  "insert or ignore into bot_models(bot_id,default_provider,default_model) values('default','p','m')",
  "update bot_models set default_provider='p',default_model='m'",
  `insert or replace into clock values(1,'${r.pick(zones)}')`,
  ...Array.from({ length: 6 }, (_, i) => `insert into inbox_pending values('discord','g','c${i % 3}','#l${i}','u${i}','m${i}','a','d${i}','text <${i}>','[]')`),
]
const tick = (previous: number) =>
  Effect.gen(function* () {
    takeRequests()
    /** The TypeScript scheduler only runs as a loop, so start it at the earlier time and stop it after one round. */
    const real = at
    at = previous
    yield* scheduler.pipe(Effect.tap(() => Effect.sync(() => (at = real))), Effect.andThen(Effect.sleep(30)), Effect.scoped)
    return takeRequests()
  })
const run: Record<string, (...a: any[]) => Effect.Effect<any, any, any>> = {
  clock: s => Effect.sync(() => void (at = s)),
  nextCron,
  nextCheckin: (c, zone, after) => Effect.sync(() => nextCheckin(c, zone, after)),
  calendar: () => calendar,
  addSchedule: (body, kind, when, timezone) => Effect.flatMap(scheduleOperations, o => o.schedulesAdd({ text: body, kind, when, timezone })).pipe(Effect.as(null)),
  addWatch: (body, until) => Effect.flatMap(scheduleOperations, o => o.watchesAdd({ text: body, until })).pipe(Effect.as(null)),
  setCheckin: c => Effect.flatMap(scheduleOperations, o => o.checkinSet(c)).pipe(Effect.as(null)),
  occurrences: (from, to) => Effect.flatMap(scheduleOperations, o => o.schedulesOccurrences({ from, to })),
  tool: (name, input) => automation(name, JSON.parse(input)).pipe(Effect.map(s => JSON.parse(s))),
  tick,
}
const real = Effect.runSync(Clock.Clock)
const clock = Object.assign(Object.create(real), {
  currentTimeMillis: Effect.sync(() => (at ? at * 1000 : real.currentTimeMillisUnsafe())),
  currentTimeMillisUnsafe: () => (at ? at * 1000 : real.currentTimeMillisUnsafe()),
})
const ts = (await Effect.runPromise(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    for (const s of setup) yield* sql.unsafe(s)
    return yield* Effect.forEach(list, ({ fn, args }) =>
      Effect.suspend(() => run[fn]!(...args)).pipe(
        Effect.map(ok => ({ ok: ok ?? null })),
        Effect.catchCause(() => Effect.succeed({ error: true })),
        Effect.provideService(Clock.Clock, clock as any),
      ),
    )
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        sqliteLayer(join(work, 'ts')),
        BunServices.layer,
        BunCrypto.layer,
        Logger.layer([]),
        Layer.succeed(Language, fakeAnswer),
        Layer.succeed(Actions, (name, input) => Effect.succeed(JSON.stringify({ action: name, args: input }))),
        Layer.effect(Changes, PubSub.sliding<string>(16)),
      ),
    ),
  ) as Effect.Effect<any[]>,
)) as any[]
const blood = (await runBlood(join(work, 'blood'), [...setup.map(s => ({ fn: 'auto.sql', args: [s] })), ...list.map(c => ({ fn: 'auto.' + c.fn, args: c.args }))])).slice(setup.length)

/** Error texts come from different libraries, so failing on both sides is enough. */
const plain = (v: any) => ('error' in v ? 'error' : show(v.ok))
const failures = list.flatMap((c, i) => {
  const [a, b] = [plain(ts[i]), plain(blood[i])]
  if (a === b) return []
  let from = 0
  while (a[from] === b[from]) from++
  from = Math.max(0, from - 80)
  return [`#${i} ${c.fn}(${JSON.stringify(c.args)})\n    ts    ${a.slice(from, from + 240)}\n    blood ${('error' in blood[i] ? 'error ' + blood[i].error : b.slice(from)).slice(0, 240)}`]
})
const [left, right] = [dump(join(work, 'ts/agent.db')), dump(join(work, 'blood/agent.db'))]
for (const [table, lines] of left.out) if (show(lines) !== show(right.out.get(table))) failures.push(`table ${table} differs (${lines.length} vs ${right.out.get(table)?.length} rows)`)
const failed = ts.filter(x => 'error' in x).length
console.log(`automation ${seed}: ${list.length} calls, ${failed} expected errors, ${left.out.get('pending_events')!.length} events, ${failures.length} differences`)
for (const f of failures.slice(0, Number(args.show ?? 6))) console.log('  ' + f)
if (!failures.length) rmSync(work, { recursive: true, force: true })
process.exit(failures.length ? 1 : 0)
