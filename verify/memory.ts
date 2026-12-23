/** Compares memory's pure functions and its exact model prompts on random input. */
import { Effect, Layer } from 'effect'
import { BunCrypto, BunServices } from '@effect/platform-bun'
import { Language } from '@blob-1/llm'
import { checkpoint, sessionView, tokens } from '@blob-1/memory/checkpoint'
import { decodeMeta, localDate, renderInput, source } from '@blob-1/memory/inputs'
import { overflow, summarizeNode } from '@blob-1/memory/summarize'
import { clipTool, flat, pages, redact, ref, refit, render, type Part } from '@blob-1/memory/tree'
import { ModelStore } from '@blob-1/storage/llm'
import { problem } from '@blob-1/shared'
import { data, dropHalfEmoji, show } from './common.ts'
import { Random } from './calls.ts'
import { fakeAnswer, takeRequests } from './fake.ts'
import { runBlood } from './sides.ts'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const args = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')))
const seed = Number(args.seed ?? 1)
const r = new Random(seed)
const bits = ['word', ' ', '  ', '\n', '\t', ' \n ', '\u00a0', '\u3000', '\u2028', '日本語', '🎉', 'é', '&', '<b>', '"q"', '/hooks/cb/', 'abc_DEF-9', 'cbk_' + 'a'.repeat(43), 'sec_' + 'B-_9'.repeat(10) + 'xyz', 'sec_' + 'c'.repeat(44), '-', '[share:x]', "it's"]
const text = (n = 12) => Array.from({ length: r.below(n) }, () => r.pick(bits)).join('')
const long = () => {
  const unit = r.pick(['x', 'ab\n', '🎉', '日本 ', 'line of text\n', text(8) || 'y'])
  return unit.repeat(Math.ceil(r.pick([10, 1999, 2001, 14936, 29999, 30000, 30001, 61000]) / Array.from(unit).length)) + text()
}
const opt = <T>(make: () => T) => (r.next() < 0.4 ? undefined : make())
const person = () => ({ name: text(4), id: text(3), ...(r.next() < 0.3 && { bot: r.next() < 0.5 }) })
const attachment = () => ({ name: text(3), content_type: r.pick([undefined, null, 'image/png']), size: r.pick([undefined, null, 12, 0]), url: 'http://x/' + text(2) })
const list = <T>(make: () => T, n = 3) => Array.from({ length: r.below(n) }, make)
const quote = () => ({ author: person(), message: text(3), text: text(), attachments: opt(() => list(attachment)) })
const home = () => r.pick([undefined, true, false, 1, 0, 'x'])
const reply = () => r.pick([undefined, null, 'm12'])
const meta = () =>
  r.pick([
    () => ({
      type: 'message',
      [r.pick(['messenger', 'interface'])]: 'discord',
      author: person(),
      where: text(3),
      message: opt(() => text(2)),
      to: r.below(50),
      images: opt(() => ['a.png']),
      earlier: r.pick([undefined, null, 3]),
      inline: opt(() => r.next() < 0.5),
      unaddressed: opt(() => r.next() < 0.5),
      quote: r.pick([undefined, null, quote()]),
      attachments: opt(() => list(attachment)),
      ordered: opt(() => true),
      missed: opt(() => list(() => ({ ...quote(), date: '2026-01-01', quote: opt(quote), replyTo: opt(() => 'x') }))),
      extra: 1,
    }),
    () => ({ type: 'report', task: text(2), status: 'done', for: reply() }),
    () => ({ type: 'reminder', task: text(2), running: '1h', last_activity: '2m', for: reply() }),
    () => ({ type: 'event', source: r.pick(['job', 'webhook']), name: text(2), for: reply(), home: home() }),
    () => ({ type: 'scheduled', id: 's1', due: '2026-01-01', timezone: 'UTC', late: reply(), to: r.pick([undefined, null, 4]), home: home(), for: reply() }),
    () => ({ type: 'checkin', time: 'now', home: home() }),
    () => ({ type: 'unknown' }),
    () => ({ type: 'report', task: 5 }),
  ])()
const line = (part: Part) => ({ part, text: r.pick([text(), 'n'.repeat(r.below(600)), text(40)]) })
/** A tree where a parent exists only when both children do, as in real data. */
const tree = (count: number) => {
  let level = Array.from({ length: count }, (_, i) => i).filter(() => r.next() < 0.95)
  const out: { part: Part; text: string }[] = []
  for (let l = 0; level.length; l++) {
    for (const i of level) out.push(line({ l, i }))
    const have = new Set(level)
    level = level.filter(i => i % 2 === 0 && have.has(i + 1) && r.next() < 0.9).map(i => i / 2)
  }
  return out
}
const view = (nodes: { part: Part }[], count: number) => {
  const parts: Part[] = []
  for (let at = 0; at < count; ) {
    const options = nodes.filter(n => n.part.i * 2 ** n.part.l === at && (n.part.i + 1) * 2 ** n.part.l <= count)
    const part = options.length ? r.pick(options).part : { l: 0, i: at }
    parts.push(part)
    at = (part.i + 1) * 2 ** part.l
  }
  return { parts, batch: r.next() < 0.5 }
}
const toolCall = () =>
  r.pick([
    { tool_name: 'read', content: JSON.stringify({ path: 'src/' + text(2), offset: opt(() => 3) }) },
    { tool_name: 'write', content: JSON.stringify({ path: 'b' + r.below(4), content: text() }) },
    { tool_name: 'edit', content: JSON.stringify({ path: 'b' + r.below(4), edits: [{ oldText: 'a', newText: 'b' }] }) },
    { tool_name: 'edit', content: JSON.stringify({ path: 'bad', edits: [{ oldText: 'a' }] }) },
    { tool_name: 'read', content: JSON.stringify({ path: 'bad', extra: 1 }) },
    { tool_name: 'read', content: '{nope' },
    { tool_name: 'bash', content: '{"command":"ls"}' },
  ])
const transcript = () => {
  const rows: any[] = []
  const n = 1 + r.below(40)
  for (let i = 0; i < n; i++) {
    const role = i === 0 ? r.pick(['user', 'summary']) : r.pick(['user', 'assistant', 'tool_call', 'tool_call', 'tool_result', 'tool_result', 'summary'])
    const content = r.pick([text(), text(60), 'w'.repeat(r.below(9000)), role === 'tool_result' ? long() : text()])
    rows.push({
      role,
      ...(role === 'tool_call' ? toolCall() : { tool_name: null, content }),
      details: role === 'summary' ? { first_kept: r.below(i + 1), read_files: ['src/a', 'b1'], modified_files: ['b2'] } : null,
      position: i,
    })
  }
  return rows
}

const entry = (e: any) => ({ ...e, tool_name: e.tool_name ?? undefined, details: e.details ?? undefined, images: [] })
type Run = (...a: any[]) => Effect.Effect<any, any, any>
const traced = (e: Effect.Effect<any, any, any>) =>
  Effect.suspend(() => {
    takeRequests()
    return e.pipe(Effect.map(result => ({ result: result ?? null, requests: takeRequests() })))
  })
const map = (lines: any[]) => new Map(lines.map(n => [ref(n.part), n.text]))
const functions: Record<string, { args: () => any[]; run: Run; weight?: number }> = {
  flat: { args: () => [text(30)], run: s => Effect.succeed(flat(s)) },
  redact: { args: () => [text(20)], run: s => Effect.succeed(redact(s)) },
  clipTool: { args: () => [long()], run: s => Effect.succeed(clipTool(s)) },
  pages: { args: () => [r.pick([long, text])()], run: s => Effect.succeed(pages(s)) },
  render: {
    args: () => {
      const n = r.below(20)
      const nodes = tree(n)
      return [view(nodes, n), nodes, opt(() => r.below(n + 2)) ?? null]
    },
    run: (v, nodes, before) => Effect.succeed(render(v, map(nodes), before ?? undefined)),
  },
  refit: {
    args: () => {
      const n = r.below(60)
      const nodes = tree(n)
      return [view(nodes, r.below(n + 1)), nodes, n, r.pick([100, 1000, 4000, 100_000]), r.next() < 0.5]
    },
    run: (v, nodes, until, high, next) => Effect.succeed(refit(v, map(nodes), until, high, next)),
  },
  localDate: {
    args: () => [new Date(1.6e12 + r.below(3e8) * 1000).toISOString().replace('.000', ''), r.pick(['UTC', 'Asia/Tokyo', 'America/New_York', 'Asia/Yangon', 'Europe/London', 'Australia/Lord_Howe', 'America/St_Johns'])],
    run: (d, z) => Effect.sync(() => localDate(d, z)),
  },
  input: {
    args: () => [r.below(99), text(), opt(() => JSON.stringify(meta())) ?? null, opt(() => 'Mon') ?? null],
    run: (id, body, m, time) =>
      (m ? decodeMeta(m).pipe(Effect.mapError(() => problem('Invalid message details'))) : Effect.succeed(undefined)).pipe(
        Effect.map(x => [x ? source(x) : '', renderInput(id, body, x, time ?? undefined)]),
      ),
    weight: 4,
  },
  overflow: {
    args: () => [r.pick(['', 'the ']) + r.pick(['Context', 'context\n', 'CONTEXT_', 'ctx']) + r.pick(['', ' ', ' 12345678901234567', ' 123456789012345678901', '🎉'.repeat(10), ' context ']) + r.pick(['length', 'window exceeded', 'limit', 'x', 'too many tokens', 'Prompt is too long'])],
    run: s => Effect.succeed(overflow(s)),
  },
  tokens: { args: () => { const t = transcript(); return [t, text(), opt(() => ({ tokens: r.below(999), boundary: r.below(t.length + 1) })) ?? null] }, run: (t, s, u) => Effect.succeed(tokens(t.map(entry), s, u ?? undefined)) },
  sessionView: { args: () => [transcript()], run: t => Effect.succeed(sessionView(t.map(entry)).map((e: any) => e.position)) },
  checkpoint: {
    args: () => [transcript(), r.pick([17000, 20000, 30000, 60000]), r.pick([16500, 18000, 20000, 40000, 100_000]), r.next() < 0.4],
    run: (t, w, s, f) =>
      traced(checkpoint(t.map(entry), w, s, f, { provider: 'p', model: 'm', reasoning: 'low' })).pipe(
        Effect.mapError((e: any) => problem(e.message + ' after ' + takeRequests().length + ' requests')),
      ),
    weight: 8,
  },
  summarizeNode: { args: () => [r.pick([{ l: 0, i: 5 }, { l: 3, i: 2 }]), r.pick([text(40), long()]), '<chat>\n' + text() + '\n</chat>'], run: (p, s, v) => traced(summarizeNode(p, s, v)), weight: 8 },
}
const names = Object.entries(functions).flatMap(([n, f]) => Array(f.weight ?? 2).fill(n) as string[])
const planned = Array.from({ length: Number(args.count ?? 600) }, () => {
  const fn = r.pick(names)
  return { fn, args: JSON.parse(JSON.stringify(functions[fn]!.args())) }
})

const layer = Layer.mergeAll(
  BunServices.layer,
  BunCrypto.layer,
  Layer.succeed(Language, fakeAnswer),
  Layer.succeed(ModelStore, { slots: () => Effect.succeed([]) } as any),
)
const left = await Effect.runPromise(
  Effect.forEach(planned, ({ fn, args }) =>
    functions[fn]!.run(...args).pipe(
      Effect.map(ok => ({ ok: ok ?? null })),
      Effect.catch((e: any) => Effect.succeed({ error: e.message, status: e.status ?? 0 })),
    ),
  ).pipe(Effect.provide(layer)) as Effect.Effect<any[]>,
)
const dir = join(data, 'memory-' + seed)
mkdirSync(dir, { recursive: true })
const right = await runBlood(dir, planned.map(c => ({ fn: 'mem.' + c.fn, args: c.args })))
const failures = planned.flatMap((c, i) => {
  const [a, b] = [dropHalfEmoji(show(left[i])), show(right[i])]
  if (a === b) return []
  let at = 0
  while (a[at] === b[at]) at++
  return [`#${i} ${c.fn}\n    ts    …${a.slice(Math.max(0, at - 80), at + 160)}\n    blood …${b.slice(Math.max(0, at - 80), at + 160)}\n    args  ${JSON.stringify(c.args).slice(0, 300)}`]
})
const errors = left.filter(x => 'error' in x).length
const requests = left.reduce((n, x) => n + (x.ok?.requests?.length ?? 0), 0)
console.log(`memory ${seed}: ${planned.length} calls to ${Object.keys(functions).length} functions, ${requests} model requests, ${errors} expected errors, ${failures.length} differences`)
for (const f of failures.slice(0, Number(args.show ?? 6))) console.log('  ' + f)
process.exit(failures.length ? 1 : 0)
