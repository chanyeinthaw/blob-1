/**
 * Runs the whole agent on both sides against a model that follows a script: chat turns, tools, tasks, background
 * commands and events. Every model request, every message and every table must match.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ConfigProvider, Effect, Layer, Logger, PubSub, Queue } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { BunCrypto, BunServices } from '@effect/platform-bun'
import { SqlClient } from 'effect/sql'
import { LocalEnvironmentLive } from '@blob-1/environment/local'
import { Extensions } from '@blob-1/extensions'
import { chat } from '@blob-1/harness'
import { Language } from '@blob-1/llm'
import { Mcp } from '@blob-1/mcp'
import { Memory, openMemory } from '@blob-1/memory'
import { MessengerRegistry, receiveWebMessage } from '@blob-1/messenger'
import { makeRegistry } from '@blob-1/messenger/registry'
import { PresenceLive } from '@blob-1/messenger/presence'
import { Actions, Changes, problem, Settings } from '@blob-1/shared'
import { Vault } from '@blob-1/secrets/vault'
import { event } from '@blob-1/storage/events'
import { sqliteLayer } from '@blob-1/storage/sqlite'
import { Random } from './calls.ts'
import { data, dropHalfEmoji, dump, show } from './common.ts'
import { fakeAnswer } from './fake.ts'
import { spawnTool, type PlannedCall } from './sides.ts'

const args = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')))
const seed = Number(args.seed ?? 1)
const r = new Random(seed)
const maybe = <T>(p: number, make: () => T) => (r.next() < p ? make() : undefined)
const work = join(data, 'agent-' + seed)
rmSync(work, { recursive: true, force: true })

interface Step { text?: string; calls?: { name: string; arguments: any }[]; error?: string; tokens?: number; wait?: boolean }
const words = ['On it.', 'Done 🎉', 'မင်္ဂလာပါ', 'see <this> & that', 'NO_UPDATES', '  NO_UPDATES\n', '']
const text = () => r.pick(words)
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
let tasks = 0
const call = (name: string, input: any = {}) => ({ name, arguments: input })
const both = () =>
  r.pick<() => any>([
    () => call('zoom', { id: r.pick([0, 1, 2, 500, 'i1', 'i9', 'nope']), n: maybe(0.4, () => r.pick([1, 2, 3])), at: maybe(0.2, () => 3) }),
    () => call('date', { id: r.pick([0, 1, 999]) }),
    () => call('secret', { action: r.pick(['list', 'share', 'request']), name: r.pick(['TOKEN', 'missing', 'bad name']), label: 'L', ttl_minutes: maybe(0.3, () => 9) }),
    () => call('ext_search', { query: 'x', offset: maybe(0.3, () => 1) }),
    () => call('ext_execute', { extension: 'share', tool: r.pick(['go', 'break']), arguments: maybe(0.5, () => ({ a: [1, { b: null }] })) }),
    () => call(r.pick(['nothing', 'bash', 'send']), { command: 'ls' }),
    () => call('secret', { action: r.pick(['list', 'burn']), ttl_minutes: r.pick([0, 1441, 1.5]) }),
    () => call('ext_execute', { extension: 'a', tool: 'b', ...r.pick<any>([{ timeout: 0 }, { timeout: 1e6 }, { arguments: 3 }]) }),
    () => call('zoom', r.pick<any>([{}, { id: 1.5 }, { id: true }, { id: 1, n: 'x' }, [], 'x'])),
  ])()
const taskCall = () =>
  r.pick<() => any>([
    both,
    () => call('read', { path: r.pick(['note.txt', 'pic.png', 'missing.txt', 'long.txt']) }),
    () => call('write', { path: 'out.txt', content: 'written ' + r.below(9) }),
    () => call('edit', { path: 'note.txt', edits: [{ oldText: 'hello', newText: 'hello there' }] }),
    () => call('bash', { command: r.pick(['echo hi', 'exit 4', 'seq 1 3000 | tail -n 3', 'echo secret cbk_' + 'a'.repeat(43)]) }),
    () => call('mcp_search', { query: 'x' }),
    () => call('mcp_execute', { server: 'none', name: 'x' }),
    () => call('manage_skills', { action: r.pick(['list', 'read', 'set_mode', 'save', 'remove']), name: 'helper', mode: 'chat', path: 'skilldir' }),
    () => call('messenger', r.pick([{ action: 'history', to: 'd1' }, { action: 'channels', messenger: 'chatty' }, { action: 'participants', to: 'd1' }, { action: 'search', messenger: 'chatty', query: 'web' }])),
  ])()
const taskSteps = (): Step[] => [
  { wait: true, calls: [taskCall()] },
  ...Array.from({ length: r.below(4) }, (): Step => r.pick<() => Step>([
    () => ({ text: maybe(0.3, text), calls: Array.from({ length: 1 + r.below(3) }, taskCall), tokens: maybe(0.5, () => r.pick([500, 40_000])) }),
    () => ({ calls: [taskCall()] }),
    () => ({ calls: [call('bash', { command: 'printf "%06000d" 7' })], tokens: 100 }),
    () => ({ error: 'prompt is too long' }),
  ])()),
  ...(r.next() < 0.15 ? [{ error: 'The provider fell over' }] : [{ text: r.pick(['All done.', 'Result: 42', '']) }]),
]
const brief = () => {
  const name = 't' + ++tasks
  add('script', name, taskSteps())
  return { task: `[${name}] do something ${r.below(9)}`, ...maybe(0.4, () => ({ for: 'm1' })), ...maybe(0.2, () => ({ provider: 'p', model: 'small' })), ...maybe(0.2, () => ({ reasoning: 'high' })) }
}
const chatCall = () =>
  r.pick<() => any>([
    both,
    () => call('send', { text: 'x', files: r.pick<any>(['a', [1], Array(11).fill('a')]) }),
    () => call('settings', { action: 'checkin_set', every: r.pick<any>([5, true, 300.5]) }),
    () => call('send', { text: r.pick(['Hi!', 'x'.repeat(301), 'Look 🎉']), ...r.pick<any>([{ reply: 'm0' }, { to: 'd1' }, { to: 'home' }, { reply: 'm0', thread: true }]) }),
    () => call('notify', { title: 'News', text: 'Something **happened**' }),
    () => call('pin', r.pick<any>([{ action: 'add', text: 'Be brief & kind', until: maybe(0.5, () => r.pick(['2099-01-01T00:00:00Z', '2099-01-01T00:00+09:00', '2001-01-01T00:00:00Z', 'soon'])) }, { action: 'list' }, { action: 'remove', ids: [1] }, { action: 'remove' }])),
    () => call('skill', { name: r.pick(['helper', 'quiet', 'nope']), offset: maybe(0.3, () => 2) }),
    () => call('schedule', { action: r.pick(['add', 'list', 'remove']), text: 'water', cron: '0 9 * * *', id: 's1' }),
    () => call('watch', { action: r.pick(['list', 'add']), text: 'the door' }),
    () => call('settings', { action: r.pick(['show', 'checkin_show']) }),
    () => call('task', { action: 'models', search: r.pick(['', 'SMALL', 'zz']) }),
    () => call('task', { action: 'spawn', tasks: r.pick<any>([[], [{ task: 'x', provider: 'p' }], [{ task: 'x', provider: 'p', model: 'nope' }]]) }),
    () => call('task', { action: r.pick(['stop', 'tell']), task: 'nobody', text: 'hey' }),
    () => call('job', { action: r.pick(['list', 'stop']), id: 'nobody' }),
  ])()

const list: PlannedCall[] = []
const add = (fn: string, ...a: any[]) => list.push({ fn, args: JSON.parse(JSON.stringify(a)) })
const turn = (steps: Step[]) => add('script', 'chat', steps)
const settle = () => add('idle')
for (let i = 0; i < Number(args.count ?? 22); i++) {
  const steps = (): Step[] => [...Array.from({ length: r.below(3) }, (): Step => ({ text: maybe(0.3, text), calls: Array.from({ length: 1 + r.below(3) }, chatCall) })), r.next() < 0.1 ? { error: 'Model offline' } : { text: text() }]
  r.pick<() => void>([
    () => (turn(steps()), add('say', { text: r.pick(['hello', 'please deploy', '🎉']), images: maybe(0.3, () => ['IMAGE']), threadId: i > 2 ? maybe(0.3, () => 1) : undefined })),
    () => (turn(steps()), add('say', { text: 'and another thing' })),
    () => (turn(steps()), add('receive', { author: { name: 'Ann', id: '7' }, where: '#general', place: { channel: 'c1', thread: null, dm: r.next() < 0.5 }, message: String(100 + i), text: 'from outside', ordered: true, missed: [{ author: { name: 'B', id: '8' }, message: String(99 + i), text: 'earlier', date: 'd' }] })),
    () => (turn(steps()), add('event', r.pick(['webhook', 'job', 'checkin']), 'thing', 'payload <x>', maybe(0.5, () => 'm1') ?? null)),
    () => (turn(steps()), add('event', 'scheduled', 's1', 'time to water', '{"due":1790000000,"timezone":"Asia/Tokyo"}')),
    /** Tasks run one by one, so their events reach the chat in a fixed order. */
    () => {
      const spec = brief()
      turn([{ calls: [call('task', { action: 'spawn', tasks: [spec] })] }, { text: 'started' }, { text: 'reported' }])
      add('say', { text: 'delegate this' })
      add('chatIdle')
      add('release')
    },
    /** A task that is told something, or stopped, in the middle of its work. */
    () => {
      const name = 't' + ++tasks
      const stops = r.next() < 0.5
      add('script', name, stops ? [r.next() < 0.5 ? { wait: true, text: 'never seen' } : { calls: [call('bash', { command: 'sleep 20' })] }] : [{ wait: true, text: 'first answer' }, { text: 'second answer' }])
      turn([{ calls: [call('task', { action: 'spawn', tasks: [{ task: `[${name}] wait`, for: 'm2' }] })] }, { text: 'started' }])
      add('say', { text: 'start it' })
      add('chatIdle')
      add('busyTask')
      turn([{ calls: [call('task', { action: 'list' })] }, { calls: [call('task', { action: stops ? 'stop' : 'tell', task: 'LAST', text: 'more <please>', ...maybe(0.5, () => ({ reason: 'enough' })) })] }, { text: 'told' }, { text: 'heard' }])
      add('say', { text: 'now this' })
      add('chatIdle')
      if (!stops) add('release')
    },
    /** A finished task that wakes up again. */
    () => {
      if (!tasks) return
      add('script', 't' + tasks, [{ wait: true, text: 'awake again' }])
      turn([{ calls: [call('task', { action: 'tell', task: 'LAST', text: 'one more thing' })] }, { text: 'told' }, { text: 'heard' }])
      add('say', { text: 'wake it' })
      add('chatIdle')
      add('release')
    },
    () => {
      turn([{ calls: [call('job', { action: 'start', command: 'sleep 0.15; ' + r.pick(['echo one; echo two', 'exit 7', 'printf "no newline"', 'seq 1 4000', 'nosuchcommand']), description: maybe(0.5, () => 'counting'), stream: false })] }, { text: 'running' }, { text: 'ended' }])
      add('say', { text: 'run it' })
    },
    () => {
      turn([{ calls: [call('job', { action: 'start', command: 'sleep 20' })] }, { calls: [call('job', { action: 'list' })] }, { text: 'running' }])
      add('say', { text: 'run it long' })
      add('chatIdle')
      turn([{ calls: [call('job', { action: 'stop', id: 'JOB' })] }, { calls: [call('job', { action: 'list' })] }, { text: 'stopped' }])
      add('say', { text: 'cancel it' })
    },
    () => {
      turn([{ calls: [call('job', { action: 'start', command: 'sleep 0.15; echo only; sleep 0.15', stream: true })] }, { text: 'NO_UPDATES' }, { text: 'NO_UPDATES' }, { text: 'NO_UPDATES' }])
      add('say', { text: 'watch it' })
    },
  ])()
  settle()
  add('requests')
}

const prepare = (dir: string) => {
  const at = (n: string) => join(dir, n)
  for (const d of ['workspace/skilldir', 'own', 'docs/images', 'skills']) mkdirSync(at(d), { recursive: true })
  writeFileSync(at('workspace/note.txt'), 'hello\nworld\n')
  writeFileSync(at('workspace/pic.png'), Buffer.from(png, 'base64'))
  writeFileSync(at('workspace/long.txt'), 'line of text\n'.repeat(6000))
  writeFileSync(at('workspace/skilldir/SKILL.md'), '---\nname: made\ndescription: Made here\n---\nbody')
  writeFileSync(at('docs/images/0123456789abcdef.png'), Buffer.from(png, 'base64'))
  for (const n of ['helper', 'quiet']) {
    mkdirSync(at('own/' + n), { recursive: true })
    writeFileSync(at(`own/${n}/SKILL.md`), `---\nname: ${n}\ndescription: ${n} <skill>\n---\n` + 'instruction\n'.repeat(n === 'helper' ? 2100 : 3))
  }
}
const setup = [
  "insert into providers values('p','openai-completions','http://x',null)",
  "insert into models(provider,id,context_window) values('p','m',null),('p','small',30000)",
  "insert into model_images values('p','m')",
  "insert or ignore into bot_models(bot_id,default_provider,default_model) values('default','p','m')",
  "update bot_models set default_provider='p',default_model='m'",
  "insert into bot_skill_modes values('default','quiet','task')",
  "insert or replace into clock values(1,'Asia/Tokyo')",
  "insert into inbox_batches(messenger,channel_id,location,url,message_count,first_date,last_date,summary,messages,created_at) values('discord','c','l','u',1,'a','b','s','[batch]',1)",
]
type Side = 'ts' | 'blood'
/** Folder names of one length, because cuts and token estimates count the paths in a prompt. */
const folder = (side: Side) => (side === 'ts' ? 'typed' : side)
/** Ids made at random, by when they first appeared, so both sides can be compared. */
const ids: Record<Side, Map<string, string>> = { ts: new Map(), blood: new Map() }
const lastOf = (side: Side, kind: string) => [...ids[side].entries()].filter(([, v]) => v.startsWith(kind)).at(-1)?.[0] ?? 'nobody'
const learn = (side: Side, kind: string, id: string) => {
  if (!ids[side].has(id)) ids[side].set(id, kind + ([...ids[side].values()].filter(v => v.startsWith(kind)).length + 1))
}
const fill = (side: Side, v: any) => JSON.parse(JSON.stringify(v).replaceAll('"IMAGE"', '"0123456789abcdef.png"').replaceAll('"LAST"', JSON.stringify(lastOf(side, 'TASK'))).replaceAll('"JOB"', JSON.stringify(lastOf(side, 'JOB'))))
const plain = (side: Side, s: string) => {
  for (const [id, name] of ids[side]) s = s.replaceAll(id, name)
  return dropHalfEmoji(s.replaceAll(join(work, folder(side)), 'DIR'))
    /** TypeScript lists skills in the order the disk gives them. */
    .replace(/( *<skill>.*?<\/skill>\\+n)+/g, all => all.split(/(?<=<\/skill>\\+n)/).sort().join(''))
    .replace(/req_[0-9a-f]{48}|shr_[0-9a-f]{48}/g, 'REQ')
    .replace(/\[share:[0-9a-f]{16}\]/g, '[share:ID]')
    .replace(/blob-(secret|bash)-[^\s"\\]+/g, 'blob-$1-FILE')
    .replace(/NotFound: FileSystem\.\w+ \(DIR\/workspace\/([^)]*)\)/g, 'Cannot read $1: no such file or folder')
    .replace(/(token_hash\\*":\\*")[0-9a-f]{64}/g, '$1HASH')
    .replace(/ time=\\+"[^"]*"/g, '')
    .replace(/202\d-\d\d-\d\dT\d\d:\d\d:\d\dZ/g, 'NOW')
    .replace(/(expiresAt|expires_at|created_at|createdAt|updated_at|lastReplyAt|last_reply_at|seen_at|read_at|readAt|nextDue|next_due)(\\*"):\d+/g, '$1$2:0')
}

/** The model, the same as `apps/verify/agent.blood`. */
const queues = new Map<string, Step[]>()
let notes: any[] = []
let passes = 0
const scriptOf = (kind: string, prompt: any) => {
  if (kind !== 'task') return kind
  for (const m of prompt.content) if (m.role === 'user') for (const p of m.content) { const hit = /Your task:\n\n\[(\w+)\]/.exec(p.text ?? ''); if (hit) return hit[1]! }
  return 'task'
}
const noted = (m: any) => {
  if (m.role === 'system') return { role: 'system', text: m.content, images: 0 }
  if (m.role === 'user') return { role: 'user', text: m.content.filter((p: any) => p.type === 'text').map((p: any) => p.text).join('|'), images: m.content.filter((p: any) => p.type === 'file').length }
  if (m.role === 'tool') return { role: 'tool', id: m.content[0].id, text: m.content[0].result, images: 0 }
  return { role: 'assistant', images: 0, parts: m.content.map((p: any) => (p.type === 'text' ? { kind: 'text', text: p.text } : { kind: 'call', id: p.id, name: p.name, arguments: JSON.stringify(p.params) })) }
}
/** Summaries depend on the size of what is summarised, because ids and times in it differ between the sides. */
const sized = (prompt: any) => {
  const user = prompt.content.filter((m: any) => m.role === 'user').flatMap((m: any) => m.content.map((p: any) => p.text ?? '')).join('')
  return { content: [{ role: 'user', content: [{ text: String(user.length - Math.max(0, user.indexOf('\n\nCompaction:'))) }] }] }
}
const says = (parts: any[], tokens = 0) => ({ output: { text: parts.filter(p => p.type === 'text').map(p => p.text).join(''), content: parts, toolCalls: parts.filter(p => p.type === 'tool-call') }, usage: { inputTokens: tokens, cachedTokens: 0, outputTokens: 0 } })
const scripted = (kind: string, prompt: any, tools: any[] = [], choice?: any, cache?: string): Effect.Effect<any, any> =>
  Effect.gen(function* () {
    if (kind !== 'chat' && kind !== 'task') return yield* fakeAnswer(kind, sized(prompt), tools, choice)
    const name = scriptOf(kind, prompt)
    notes.push({ kind, script: name, choice, cache, tools: tools.map(t => t.name).filter(n => n !== 'extension'), prompt: prompt.content.map(noted) })
    const s = queues.get(name)?.shift()
    if (!s) return says([{ type: 'text', text: kind === 'chat' ? 'NO_UPDATES' : 'finished' }])
    if (s.wait) while (!passes) yield* Effect.sleep(2)
    if (s.wait) passes--
    if (s.error) return yield* problem(s.error)
    return says([...(s.text === undefined ? [] : [{ type: 'text', text: s.text, metadata: {} }]), ...(s.calls ?? []).map((c, i) => ({ type: 'tool-call', id: 'call' + i, name: c.name, params: c.arguments, providerExecuted: false, metadata: {} }))], s.tokens)
  })

const absent = (v: any): any => (Array.isArray(v) ? v.map(absent) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && x !== undefined).map(([k, x]) => [k, absent(x)])) : v)
/** Learns new task and job ids from what the tools answered. */
const study = (side: Side, requests: any[]) => {
  for (const q of requests)
    for (const [i, m] of q.prompt.entries()) {
      if (m.role !== 'assistant') continue
      for (const p of m.parts) {
        if (p.kind !== 'call') continue
        const reply = q.prompt.slice(i + 1).find((x: any) => x.role === 'tool' && x.id === p.id)?.text ?? ''
        if (/^[0-9a-f]{10}$/.test(reply)) learn(side, p.name === 'task' ? 'TASK' : 'JOB', reply)
      }
    }
  return requests
}
const settings = (side: Side) => ({ dataDir: join(work, folder(side)), workspace: join(work, folder(side), 'workspace'), skillsDir: join(work, folder(side), 'own'), publicUrl: 'https://blob.test', extensionUrl: '' })
const results: Record<Side, any[]> = { ts: [], blood: [] }

const found = { author: { name: 'Ann', id: '7' }, message: '900', text: 'found', date: '2026-01-01' }
const transport = (frame: any) => Effect.succeed(({ 'messenger.message': found, 'messenger.history': [found], 'messenger.search': [found], 'messenger.participants': [{ name: 'Ann', id: '7', extra: 1 }], 'messenger.channels': [{ id: 'c1', name: 'general', server: 'S', guild_id: 'g', thread: false, url: 'u', place: { channel: 'c1', thread: null, dm: false } }, { id: 'c2', name: 'plain', server: 'S', guild_id: 'g', thread: true, url: 'u' }] } as any)[frame.type] ?? null)
const children = (pid: number) => Bun.spawnSync(['ps', '--ppid', String(pid), '-o', 'args=']).stdout.toString().split('\n').filter(c => c && !c.startsWith('ps '))
const runTypeScript = Effect.gen(function* () {
  yield* (yield* Vault).unlock('app key', undefined, true)
  const registry = yield* makeRegistry(() => Effect.void)
  yield* registry.handle('chatty', transport, { type: 'messenger.register', origins: ['https://chatty.test'] })
  const memory = yield* openMemory
  const mcpNone = { list: Effect.succeed({ servers: [] }), execute: (method: string) => (method === 'mcp_search' ? Effect.succeed('No matching MCP entries.') : Effect.fail(problem('MCP server is not connected'))) }
  const extensions = {
    prompts: (kind: string) => [{ extension: 'discord', text: `Be nice in ${kind} & <b>bold</b>` }],
    toolExtensions: (kind: string) => (kind === 'chat' ? ['discord', 'share'] : []),
    searchTools: (kind: string, p: any) => Effect.succeed(JSON.stringify({ searched: kind, args: JSON.parse(JSON.stringify(p)) })),
    executeTool: (kind: string, p: any, task?: string) => (p.tool === 'break' ? Effect.fail(problem('The feature broke')) : Effect.succeed(JSON.stringify({ executed: kind, args: JSON.parse(JSON.stringify(p)), task: task !== undefined }))),
    endTask: () => Effect.void,
    list: Effect.succeed({ extensions: [] }),
  }
  const inner = Layer.mergeAll(Layer.succeed(MessengerRegistry, registry), Layer.succeed(Memory, memory), Layer.succeed(Mcp, mcpNone as any), Layer.succeed(Extensions, extensions as any))
  yield* Effect.gen(function* () {
    const agent = yield* chat()
    /** Until its feed listens, an event would wait for the next one. */
    yield* Effect.sleep(50)
    const sql = yield* SqlClient.SqlClient
    /** Waits longer while steps are left in the script, as the chat may be about to start. */
    const idle = (all: boolean) =>
      Effect.gen(function* () {
        const end = Date.now() + 8000
        for (let still = 0; still < (queues.get('chat')?.length ? 60 : 6); ) {
          if (Date.now() > end) throw new Error('TypeScript never became idle at step ' + results.ts.length + ' ' + JSON.stringify([yield* agent.status, yield* Queue.size(registry.inbox), list.slice(results.ts.length - 6, results.ts.length + 1), passes]))
          yield* Effect.sleep(12)
          const s = yield* agent.status
          const [row] = yield* sql<{ n: number }>`select count(*) n from pending_events`
          const quiet = s.typingUntil === null && !(yield* Queue.size(registry.inbox)) && (!all || (!s.working && !row!.n && !jobsRunning()))
          still = quiet ? still + 1 : 0
        }
      })
    /** Jobs are private to the chat, so its child processes tell whether one runs. TypeScript leaves a stopped `sleep` running. */
    const jobsRunning = () => children(process.pid).some(c => c !== 'sleep 20')
    for (const { fn, args } of list) {
      const a = fill('ts', args)
      if (fn === 'script') queues.set(a[0], a[1])
      else if (fn === 'say') yield* receiveWebMessage(registry.inbox, a[0]).pipe(Effect.ignore)
      else if (fn === 'receive') yield* registry.handle('chatty', transport, { type: 'messenger.receive', ...a[0] })
      else if (fn === 'event') yield* event(a[0], a[1], a[2], a[3] ?? null)
      else if (fn === 'release') passes++
      else if (fn === 'busyTask') yield* Effect.sleep(120)
      else if (fn === 'idle') yield* idle(true)
      else if (fn === 'chatIdle') yield* idle(false)
      if (fn === 'requests' || fn === 'chatIdle') {
        const seen = notes.splice(0)
        results.ts.push(study('ts', JSON.parse(JSON.stringify(seen))))
      } else results.ts.push(null)
    }
  }).pipe(Effect.provide(inner))
})
prepare(join(work, folder('ts')))
process.env.BLOB_1_APP_KEY = ''
const base = Layer.mergeAll(sqliteLayer(join(work, folder('ts'))), FetchHttpClient.layer, BunServices.layer, BunCrypto.layer, args.logs ? Layer.empty : Logger.layer([]), Layer.succeed(Language, scripted as any), Layer.succeed(Settings, settings('ts')), Layer.succeed(Actions, (name, input) => Effect.succeed(JSON.stringify({ action: name, args: input }))), Layer.effect(Changes, PubSub.sliding<string>(64)), ConfigProvider.layer(ConfigProvider.fromUnknown({})))
{
  const { Database } = await import('bun:sqlite')
  await Effect.runPromise(Effect.void.pipe(Effect.provide(sqliteLayer(join(work, folder('ts'))).pipe(Layer.provide(BunServices.layer)))) as any)
  const db = new Database(join(work, folder('ts'), 'agent.db'))
  for (const s of setup) db.exec(s)
  db.close()
}
await Effect.runPromise(runTypeScript.pipe(Effect.provide(Layer.mergeAll(Vault.layer, PresenceLive, LocalEnvironmentLive).pipe(Layer.provideMerge(base))), Effect.scoped) as Effect.Effect<any>)

prepare(join(work, 'blood'))
const tool = spawnTool(join(work, 'blood'), 'agent')
const ask = async (fn: string, ...a: any[]) => {
  const reply: any = await tool.call(fn, ...a)
  if ('error' in reply) throw new Error(fn + ': ' + reply.error)
  return reply.ok
}
await ask('vault.unlock', 'app key', null, true)
for (const s of setup) await ask('auto.sql', s)
const idle = async (all: boolean) => {
  const end = Date.now() + 15000
  let left = 0
  for (let still = 0; still < (left ? 60 : 6); ) {
    if (Date.now() > end) throw new Error('Blood never became idle: ' + JSON.stringify(await ask('agent.state')))
    await Bun.sleep(8)
    const s = await ask('agent.state')
    left = s.left
    const quiet = !s.busy && (!all || (!s.tasks && !s.jobs && !(await ask('agent.pending'))))
    still = quiet ? still + 1 : 0
  }
}
for (const { fn, args } of list) {
  const a = fill('blood', args)
  if (fn === 'script') await ask('agent.script', ...a)
  else if (fn === 'say') await tool.call('msg.say', a[0])
  else if (fn === 'receive') await ask('msg.receive', a[0])
  else if (fn === 'event') await ask('agent.event', ...a)
  else if (fn === 'release') await ask('agent.release')
  /** Long enough for a task to be inside its first step. */
  else if (fn === 'busyTask') await Bun.sleep(120)
  else if (fn === 'idle') await idle(true)
  else if (fn === 'chatIdle') await idle(false)
  if (fn === 'requests' || fn === 'chatIdle') results.blood.push(study('blood', await ask('agent.requests')))
  else results.blood.push(null)
}
const running = children(tool.pid)
await tool.close()

/** What was noted, in an order that does not depend on which task asked first. */
const settled = (side: Side) =>
  results[side].map(q => q && [...q].map((x: any) => plain(side, show(absent(x)))).sort((a, b) => (a.slice(0, 40) < b.slice(0, 40) ? -1 : a.slice(0, 40) > b.slice(0, 40) ? 1 : 0)))
const [ts, blood] = [settled('ts'), settled('blood')]
let bad = 0
const shown = Number(args.show ?? 5)
const point = (a: string, b: string) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return Math.max(0, i - 80) }
const differ = (where: string, a = '(none)', b = '(none)') => {
  if (a === b) return
  if (++bad > shown) return
  const i = point(a, b), w = Number(args.width ?? 260)
  console.log(`${where}\n  ts    ${a.slice(i, i + w)}\n  blood ${b.slice(i, i + w)}`)
}
differ(`seed ${seed} processes left after every job was stopped`, '', running.join(', '))
for (const [i, q] of ts.entries()) {
  if (!q) continue
  for (let j = 0; j < Math.max(q.length, blood[i]!.length); j++) differ(`seed ${seed} step ${i} request ${j}`, q[j], blood[i]![j])
}
const [left, right] = [dump(join(work, folder('ts'), 'agent.db')), dump(join(work, 'blood/agent.db'))]
/** Absent, null and empty mean the same in stored details. */
const tidy = (v: any): any => (Array.isArray(v) ? v.map(tidy) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && !(Array.isArray(x) && !x.length)).map(([k, x]) => [k, tidy(x)])) : v)
const opened = (row: any) => Object.fromEntries(Object.entries(row).map(([k, x]) => [k, k === 'meta' || k === 'details' ? tidy(JSON.parse(String(x ?? 'null'))) : x]))
const steady = (side: Side, rows: string[] = []) => rows.map(l => plain(side, show(opened(JSON.parse(l))))).sort()
for (const [table, rows] of left.out) {
  if (/^(app_key|web_sessions)$/.test(table)) continue
  /** A summary line may cut an id short. */
  const cut = (l: string) => (table === 'memory_nodes' ? l.replace(/[0-9a-f]{1,9}"\}$/, 'CUT"}') : l)
  const [x, y] = [steady('ts', rows).map(cut), steady('blood', right.out.get(table)).map(cut)]
  for (let i = 0; i < Math.max(x.length, y.length); i++) differ(`seed ${seed} table ${table}`, x[i], y[i])
}
const count = ts.reduce((n, q) => n + (q?.length ?? 0), 0)
console.log(`seed ${seed}: ${count} model requests, ${bad} differences`)
if (!args.keep) rmSync(work, { recursive: true, force: true })
process.exit(bad ? 1 : 0)
