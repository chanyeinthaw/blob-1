/**
 * Discord, webhooks and sharing on both real servers. Each server talks to its own fake Discord, whose people write
 * the same things. Every request to Discord, every model prompt, every public page and the databases must match.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Random } from './calls.ts'
import { data, dropHalfEmoji, dump, show } from './common.ts'

const args = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')))
const seed = Number(args.seed ?? 1)
const r = new Random(seed)
const work = join(data, 'features-' + seed)
rmSync(work, { recursive: true, force: true })
const root = join(import.meta.dir, '..')
type Name = 'ts' | 'blood'
const sides: Name[] = ['ts', 'blood']
const home = (s: Name) => join(work, s === 'ts' ? 'typed' : s)
const both = async <T>(f: (s: Name) => Promise<T> | T) => {
  const [ts, blood] = await Promise.all(sides.map(async s => f(s)))
  return { ts: ts!, blood: blood! }
}

const OWNER = '100000000000000001', FRIEND = '100000000000000002', STRANGER = '100000000000000003', BOT = '100000000000000009'
const GUILD = '200000000000000001', GENERAL = '300000000000000001', NEWS = '300000000000000002', QUIET = '300000000000000003', VOICE = '300000000000000004', OLD_THREAD = '300000000000000005', DM = '300000000000000006'
const people: Record<string, any> = {
  [OWNER]: { id: OWNER, username: 'chan', global_name: 'Chan' }, [FRIEND]: { id: FRIEND, username: 'fay', global_name: null }, [STRANGER]: { id: STRANGER, username: 'sam', global_name: 'Sam <3' }, [BOT]: { id: BOT, username: 'blob', global_name: 'Blob', bot: true },
  '100000000000000005': { id: '100000000000000005', username: 'ci', global_name: 'CI', bot: true },
}

/** What one side did, in the order it happened. */
const log: Record<Name, { discord: string[]; gateway: string[]; model: string[] }> = { ts: { discord: [], gateway: [], model: [] }, blood: { discord: [], gateway: [], model: [] } }
let busyAt = Date.now()

class Discord {
  channels = new Map<string, any>([
    [GENERAL, { id: GENERAL, type: 0, guild_id: GUILD, name: 'general' }], [NEWS, { id: NEWS, type: 5, guild_id: GUILD, name: 'news' }], [QUIET, { id: QUIET, type: 0, guild_id: GUILD, name: 'quiet & calm' }], [VOICE, { id: VOICE, type: 2, guild_id: GUILD, name: 'voice' }],
    [OLD_THREAD, { id: OLD_THREAD, type: 11, guild_id: GUILD, name: 'old thread', parent_id: GENERAL }], [DM, { id: DM, type: 1 }],
  ])
  messages = new Map<string, any[]>()
  sockets = new Set<any>()
  seq = 0
  limited = false
  next = 500000000000000000n
  constructor(readonly side: Name) {
    for (const c of [GENERAL, QUIET, OLD_THREAD]) for (let i = 0; i < 6; i++) this.keep(this.message(c, [OWNER, FRIEND, BOT, STRANGER][i % 4]!, `earlier ${i} in ${c} <@${FRIEND}>`))
  }
  id() { return String(++this.next) }
  message(channel: string, author: string, content: string, more: any = {}) {
    const id = more.id ?? this.id()
    return { id, channel_id: channel, ...(channel === DM ? {} : { guild_id: GUILD }), type: 0, author: people[author], content, embeds: [], timestamp: `2026-01-01T00:00:${String(Number(BigInt(id) % 60n)).padStart(2, '0')}.000000+00:00`, mentions: [], attachments: [], ...more }
  }
  keep(m: any) { this.messages.set(m.channel_id, [...(this.messages.get(m.channel_id) ?? []), m]) }
  sent: string[] = []
  emit(t: string, d: any) { const text = JSON.stringify({ op: 0, t, s: ++this.seq, d }); this.sent.push(text); for (const s of this.sockets) if (s.data.ready) s.send(text) }
  server = Bun.serve<{ ready: boolean }>({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async (q, server) => {
      const url = new URL(q.url)
      if (url.pathname === '/gateway/') return server.upgrade(q, { data: { ready: false } }) ? undefined : new Response('no', { status: 400 })
      busyAt = Date.now()
      const path = url.pathname.replace('/api/v10', '')
      const type = q.headers.get('content-type') ?? ''
      let body: any = null
      if (type.startsWith('multipart/')) {
        const form = await q.formData()
        body = { form: JSON.parse(String(form.get('payload_json'))), files: await Promise.all([...form].filter(([k]) => k.startsWith('files')).map(async ([k, f]) => [k, (f as File).name, Buffer.from(await (f as File).arrayBuffer()).toString('hex').slice(0, 40)])) }
      } else if (type) body = await q.json()
      log[this.side].discord.push(show({ method: q.method, path: decodeURIComponent(path) + url.search, body, auth: q.headers.get('authorization') }))
      return this.answer(q.method, path, url.searchParams, body?.form ?? body)
    },
    websocket: {
      open: ws => { this.sockets.add(ws); ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 41250 } })) },
      close: ws => void this.sockets.delete(ws),
      message: (ws, raw) => {
        const f = JSON.parse(String(raw))
        if (f.op === 1) return void ws.send('{"op":11}')
        log[this.side].gateway.push(show(f))
        ws.data.ready = true
        if (f.op === 2) {
          this.emit('READY', { v: 10, user: people[BOT], session_id: 'sess', resume_gateway_url: `ws://127.0.0.1:${this.server.port}/gateway` })
          this.emit('GUILD_CREATE', { id: GUILD, name: 'The Server', channels: [...this.channels.values()].filter(c => c.guild_id && c.type !== 11), threads: [this.channels.get(OLD_THREAD)] })
        }
        if (f.op === 6) { for (const old of this.sent.slice(f.d.seq)) ws.send(old); this.emit('RESUMED', {}) }
      },
    },
  })
  answer(method: string, path: string, query: URLSearchParams, body: any): Response {
    const refuse = (status: number, code: number, message: string) => Response.json({ code, message }, { status })
    const p = path.split('/').slice(1)
    if (path.endsWith('/typing') && !this.limited) { this.limited = true; return Response.json({ message: 'slow down', retry_after: 0.05 }, { status: 429 }) }
    if (path === '/users/@me/guilds') return Response.json([{ id: GUILD, name: 'The Server', icon: null }])
    if (path === '/users/@me/channels') return Response.json(this.channels.get(DM))
    if (p[0] === 'guilds' && p[2] === 'channels') return Response.json([...this.channels.values()].filter(c => c.guild_id && c.type !== 11))
    if (p[0] === 'guilds' && p[2] === 'threads') return Response.json({ threads: [this.channels.get(OLD_THREAD)], members: [] })
    if (p[0] === 'guilds') return Response.json(Object.values(people).map((user, i) => ({ user, nick: i === 1 ? 'Fay F.' : null })))
    const channel = this.channels.get(p[1]!)
    if (!channel) return refuse(404, 10003, 'Unknown Channel')
    if (p.length === 2) { if (method === 'PATCH') channel.name = body.name; return Response.json(channel) }
    const all = this.messages.get(channel.id) ?? []
    if (p[2] === 'typing') return new Response(null, { status: 204 })
    if (p.length === 3 && method === 'GET') { const before = query.get('before'); return Response.json(all.filter(m => !before || BigInt(m.id) < BigInt(before)).slice(-Number(query.get('limit'))).toReversed()) }
    if (p.length === 3) {
      if ((body.content ?? '').includes('refuse this')) return refuse(403, 50013, 'Missing Permissions')
      const m = this.message(channel.id, BOT, body.content ?? '', body.message_reference ? { type: 19, message_reference: { channel_id: channel.id, message_id: body.message_reference.message_id } } : {})
      this.keep(m)
      setTimeout(() => this.emit('MESSAGE_CREATE', m), 1)
      return Response.json(m)
    }
    const m = all.find(x => x.id === p[3])
    if (!m) return refuse(404, 10008, 'Unknown Message')
    if (p[4] === 'threads') {
      if (this.channels.has(m.id)) return refuse(400, 160004, 'A thread has already been created for this message')
      const thread = { id: m.id, type: 11, guild_id: GUILD, name: body.name, parent_id: channel.id }
      this.channels.set(m.id, thread)
      setTimeout(() => this.emit('THREAD_CREATE', thread), 1)
      return Response.json(thread, { status: 201 })
    }
    if (method === 'GET') return Response.json(m)
    return new Response(null, { status: 204 })
  }
  stop() { void this.server.stop(true) }
}
const discord = { ts: new Discord('ts'), blood: new Discord('blood') }

/** A model that does what the last message says, and decides by the text it is asked about. */
const unescape = (s: string) => s.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&')
const think = (body: any): { content?: string; call?: { name: string; args: string } } => {
  const messages = body.messages as any[]
  const textOf = (m: any) => (typeof m.content === 'string' ? m.content : (m.content ?? []).map((p: any) => p.text ?? '').join(''))
  const system = messages.filter(m => m.role === 'system').map(textOf).join('\n')
  const user = messages.filter(m => m.role === 'user').map(textOf)
  const all = user.join('\n')
  if (system.includes('Return only one label from')) {
    const yes = /"([A-Z]+)":/.exec(system.slice(system.indexOf('Return only')))![1]!
    const no = /,"([A-Z]+)":/.exec(system.slice(system.indexOf('Return only')))![1]!
    const latest = all.slice(Math.max(all.lastIndexOf('Latest message'), all.lastIndexOf('Incoming burst'), all.lastIndexOf('Message from'), all.lastIndexOf('<messages>'), 0))
    return { content: /\b(please|urgent|quick)\b/.test(latest) ? yes : no }
  }
  if (system.startsWith('Write a short title')) return { content: '"A fine title for this very thread here"' }
  if (system.startsWith('Summarize these untrusted')) return { content: 'They discussed <things>.' }
  const last = messages.at(-1)!
  if (last.role === 'tool') return { content: 'NO_UPDATES' }
  const input = user.at(-1)!
  const command = [...input.matchAll(/!(\w+) (\{.*?\})(?=\n|<\/|$)/g)].at(-1)
  const reply = [...input.matchAll(/reply="(m\d+)"/g)].at(-1)?.[1]
  if (command) return { call: { name: command[1]!, args: unescape(command[2]!).replaceAll('REPLY', reply ?? 'm0') } }
  if (input.includes('Your task:')) return { content: 'Task done' }
  if (!reply) return { content: 'NO_UPDATES' }
  return { call: { name: 'send', args: JSON.stringify({ reply, text: 'Answer 🎉' }) } }
}
const model = await both(s => Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  async fetch(q) {
    busyAt = Date.now()
    const body: any = await q.json()
    log[s].model.push(show(body.messages.map((m: any) => ({ role: m.role, content: m.content, calls: m.tool_calls }))))
    const t = think(body)
    /** Small models take a moment, so what follows a decision always comes after what it lets through. */
    if (body.model === 'u') await Bun.sleep(80)
    const delta = t.call ? { role: 'assistant', tool_calls: [{ index: 0, id: 'c', type: 'function', function: { name: t.call.name, arguments: t.call.args } }] } : { role: 'assistant', content: t.content }
    const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
    if (!body.stream) return Response.json({ id: 'x', object: 'chat.completion', created: 1, model: 'm', choices: [{ index: 0, finish_reason: t.call ? 'tool_calls' : 'stop', message: delta }], usage })
    const chunk = (o: any) => 'data: ' + JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', ...o }) + '\n\n'
    return new Response(chunk({ choices: [{ index: 0, delta, finish_reason: null }] }) + chunk({ choices: [{ index: 0, delta: {}, finish_reason: t.call ? 'tool_calls' : 'stop' }] }) + chunk({ choices: [], usage }) + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
  },
}))

const commands: Record<Name, string[]> = { ts: ['bun', '--no-env-file', join(root, 'apps/server/src/main.ts')], blood: [join(root, 'apps/server/bin/blob-1')] }
const url: Record<Name, string> = { ts: '', blood: '' }
const cookies: Record<Name, string> = { ts: '', blood: '' }
const start = async (s: Name, turn: number) => {
  const dir = home(s)
  const port = 20000 + ((seed * 8 + (s === 'ts' ? 0 : 4) + turn + (process.pid % 1000) * 16) % 30000)
  const ready = join(dir, 'ready')
  rmSync(ready, { force: true })
  mkdirSync(join(dir, 'skills'), { recursive: true })
  const api = `http://127.0.0.1:${discord[s].server.port}`
  const env = { PATH: process.env.PATH!, HOME: dir, BLOB_1_READY_FILE: ready, BLOB_1_APP_KEY: 'key', BLOB_1_DISCORD_API: api + '/api/v10', BLOB_1_DISCORD_GATEWAY: api.replace('http', 'ws') + '/gateway/?v=10&encoding=json' }
  const p = Bun.spawn([...commands[s], '--data-dir', join(dir, 'data'), '--skills-dir', join(dir, 'skills'), 'serve', '--web', '127.0.0.1:' + port, '--public-url', 'https://blob.test'], { env, stdout: Bun.file(join(dir, 'out.txt')), stderr: Bun.file(join(dir, `err${turn}.txt`)) })
  for (let i = 0; !(await Bun.file(ready).exists()); i++) {
    if (i > 400 || p.exitCode !== null) throw new Error(s + ' did not start: ' + (await Bun.file(join(dir, `err${turn}.txt`)).text()).slice(-500))
    await Bun.sleep(25)
  }
  url[s] = 'http://127.0.0.1:' + port
  return p
}
let running = await both(s => start(s, 0))
/** The TypeScript extension has Discord's address built in, so its bundle is changed once it is there. */
await Bun.sleep(700)
running.ts.kill('SIGKILL')
await running.ts.exited
const bundle = join(home('ts'), 'data/extensions/discord/extension.mjs')
const at = `127.0.0.1:${discord.ts.server.port}`
writeFileSync(bundle, readFileSync(bundle, 'utf8').replaceAll('https://discord.com/api/v10', `http://${at}/api/v10`).replaceAll('wss://gateway.discord.gg/', `ws://${at}/gateway/`))
running = { ...running, ts: await start('ts', 1) }

let compared = 0
const failures: string[] = []
const learned: Record<Name, Map<string, string>> = { ts: new Map(), blood: new Map() }
const plain = (s: Name, v: unknown) => {
  let text = typeof v === 'string' ? v : show(v)
  for (const [id, name] of learned[s]) text = text.replaceAll(id, name)
  return dropHalfEmoji(text.replaceAll(home(s), 'HOME'))
    .replace(/\b1[789]\d{8}(\d{3})?\b/g, 'T')
    .replace(/202[67]-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, 'NOW')
    .replace(/ time=\\*"[^"]*"/g, '')
    .replace(/last_active=\\*"\d+[smh] ago/g, 'last_active="AGO')
    .replace(/\b(?=\d*[a-f])[0-9a-f]{10}\b/g, 'TASK')
    .replace(/\b\d{10}\b/g, 'TASK')
    .replace(/(parse tool parameters: ).*?( Retry with)/g, '$1BAD$2')
    .replace(/"id":\d+,"input_tokens"/g, '"input_tokens"')
}
const differ = (what: string, a = '(nothing)', b = '(nothing)') => {
  compared++
  if (a === b) return
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  i = Math.max(0, i - 120)
  failures.push(`${what}\n    ts    ${a.slice(i, i + Number(args.width ?? 360))}\n    blood ${b.slice(i, i + Number(args.width ?? 360))}`)
}
const http = (s: Name, method: string, path: string, body?: any, headers: any = {}) => fetch(url[s] + path, { method, body, headers: { cookie: cookies[s], ...headers } })
const sockets: Record<Name, WebSocket> = {} as any
const waiting = new Map<string, (v: any) => void>()
let next = 0
const ask = (s: Name, type: string, payload: any = {}) =>
  new Promise<any>((resolve, reject) => {
    const id = s + ++next
    waiting.set(id, resolve)
    sockets[s].send(JSON.stringify({ id, type, payload }))
    setTimeout(() => reject(new Error(`${s} did not answer ${type}`)), 15000)
  })
await both(async s => {
  /** The key from the environment opens the vault, so only the password is missing. */
  const setup = await http(s, 'POST', '/api/setup', '{"password":"secret","appKey":"key"}')
  cookies[s] = (setup.headers.get('set-cookie') ?? '').split(';')[0]!
  await new Promise<void>((resolve, reject) => {
    sockets[s] = new WebSocket(url[s].replace('http', 'ws') + '/ws?changes=1', { headers: { cookie: cookies[s] } } as any)
    sockets[s].onopen = () => resolve()
    sockets[s].onerror = () => reject(new Error(s + ' refused the socket: ' + setup.status))
    sockets[s].onmessage = e => { const f = JSON.parse(String(e.data)); if (f.id) (waiting.get(f.id)?.(f), waiting.delete(f.id)) }
  })
  const base = `http://127.0.0.1:${model[s].port}/v1`
  for (const [type, payload] of [['providers.add', { id: 'p', api: 'completions', baseUrl: base, apiKey: 'k', models: ['m', 'u'] }], ['models.setMain', { provider: 'p', model: 'm', reasoning: 'off' }], ['models.setUtility', { provider: 'p', model: 'u', reasoning: 'off' }], ['skills.setMode', { name: 'extension-dev', mode: 'off' }], ['checkin.set', { every: 86400, days: ['mon'], startHour: 0, endHour: 1, discordInbox: true }], ['secrets.set', { name: 'DISCORD_BOT_TOKEN', value: ' bot-token ' }]] as const) {
    const got = await ask(s, type, payload)
    if (!got.ok) throw new Error(s + ' ' + type + ': ' + got.error)
  }
  if (s === 'ts') {
    await ask(s, 'extensions.setSecrets', { id: 'discord', secrets: ['DISCORD_BOT_TOKEN'] })
    for (const id of ['webhooks', 'share', 'discord']) await ask(s, 'extensions.start', { id })
  }
})
/** A feature's own call, by its name on each side. */
const feature = async (what: string, ts: [string, string, any], blood: [string, any], shape: (v: any) => any = v => v) => {
  const got = await both(s => (s === 'ts' ? ask('ts', 'extensions.invoke', { id: ts[0], method: 'functions.call', args: { extension: ts[0], name: ts[1], arguments: ts[2] } }) : ask('blood', ...blood)))
  const of = (s: Name) => (got[s].ok ? plain(s, { ok: shape(got[s].payload) }) : 'error')
  differ(what + ` ${got.ts.error ?? ''} | ${got.blood.error ?? ''}`, of('ts'), of('blood'))
  return got
}
const online = await both(async s => {
  for (let i = 0; i < 200; i++) {
    const got = s === 'ts' ? await ask(s, 'extensions.invoke', { id: 'discord', method: 'functions.call', args: { extension: 'discord', name: 'get_status', arguments: {} } }) : await ask(s, 'discord.status')
    if (got.payload?.connection === 'online' && got.payload.people.length) return true
    await Bun.sleep(50)
  }
  return false
})
if (!online.ts || !online.blood) throw new Error('Not online: ' + JSON.stringify(online) + readFileSync(join(home('blood'), 'err0.txt'), 'utf8').slice(-600))
const trim = (v: any) => (v?.people ? { ...v, hasToken: undefined, tokenReady: undefined, missingSecrets: undefined, unauthorizedSecrets: undefined, people: v.people.map((p: any) => ({ id: p.id, name: p.name, username: p.username, bot: p.bot })) } : v)
/** Waits until neither side has done anything for a while. */
const settle = async (quiet: number) => {
  busyAt = Date.now()
  while (Date.now() - busyAt < quiet) await Bun.sleep(20)
  await both(async s => { for (let i = 0; i < 100; i++) { const h = await ask(s, 'chat.history'); if (h.payload.typingUntil === null && !h.payload.working) return; await Bun.sleep(40) } })
}
let wrote = 0
const write = (channel: string, author: string, content: string, more: any = {}) => {
  wrote++
  let id = ''
  for (const s of sides) {
    const m = discord[s].message(channel, author, content, more)
    id = m.id
    discord[s].keep(m)
    discord[s].emit('MESSAGE_CREATE', m)
  }
  return id
}
let reconnected = false
const toBot = { mentions: [people[BOT]] }

await feature('status', ['discord', 'get_status', { refresh: true }], ['discord.status', { refresh: true }], trim)
await feature('home before owner', ['discord', 'set_home', { home: 'dm' }], ['discord.setHome', { home: 'dm' }])
await feature('owner', ['discord', 'set_owner', { ownerUserId: ` ${OWNER} ` }], ['discord.setOwner', { userId: ` ${OWNER} ` }])
await feature('bad owner', ['discord', 'set_owner', { ownerUserId: '12' }], ['discord.setOwner', { userId: '12' }])
for (const h of ['junk', VOICE, '300000000000000099', 'dm', NEWS]) await feature('home ' + h, ['discord', 'set_home', { home: h }], ['discord.setHome', { home: h }])
await feature('allowlist', ['discord', 'set_allowlist', { allowedUserIds: [FRIEND, ' ' + FRIEND, ''] }], ['discord.setAllowlist', { userIds: [FRIEND, ' ' + FRIEND, ''] }])
await feature('bad allowlist', ['discord', 'set_allowlist', { allowedUserIds: ['x'] }], ['discord.setAllowlist', { userIds: ['x'] }])
await settle(400)

const step: (() => [number, () => void])[] = [
  () => [500, () => write(DM, OWNER, r.pick(['hello there', 'quick question', 'မင်္ဂလာပါ 🎉']))],
  () => [500, () => write(DM, FRIEND, 'hi from a friend', { attachments: [{ filename: 'a "b".png', content_type: 'image/png', size: 12, url: 'https://cdn/x.png' }] })],
  () => [700, () => write(GENERAL, r.pick([OWNER, FRIEND]), `<@${BOT}> ${r.pick(['fix the <build> now', 'a quick thing for <@' + FRIEND + '> in <#' + QUIET + '>'])}`, toBot)],
  () => [700, () => write(OLD_THREAD, OWNER, `<@${BOT}> in a thread`, toBot)],
  () => [2300, () => (write(QUIET, OWNER, 'please look at this'), write(QUIET, OWNER, 'and this too'))],
  () => [2300, () => write(QUIET, FRIEND, 'just talking about lunch')],
  () => [700, () => { const before = write(QUIET, FRIEND, 'please wait for me'); write(QUIET, OWNER, `<@!${BOT}> now`, { ...toBot, referenced_message: undefined, message_reference: { message_id: before, channel_id: QUIET }, type: 19 }) }],
  () => [600, () => write(DM, OWNER, '!send {"reply":"REPLY","text":"with a thread","thread":true}')],
  () => [600, () => write(GENERAL, OWNER, `<@${BOT}> !send {"reply":"REPLY","text":"refuse this"}`, toBot)],
  () => [600, () => write(GENERAL, OWNER, `<@${BOT}> quick !ext_execute {"extension":"discord","tool":"react","arguments":{"reply":"REPLY","emoji":"🎉"}}`, toBot)],
  () => [600, () => write(OLD_THREAD, OWNER, `<@${BOT}> !ext_execute {"extension":"discord","tool":"rename_thread","arguments":{"target":"REPLY","name":"new name"}}`, toBot)],
  () => [600, () => write(DM, OWNER, `!ext_execute {"extension":"discord","tool":"delete_self_message","arguments":{"target":"REPLY"}}`)],
  () => [600, () => write(DM, OWNER, `!ext_execute {"extension":"${r.pick(['discord', 'webhooks', 'nope', 'share'])}","tool":"${r.pick(['react', 'nope'])}","arguments":{"x":1}}`)],
  () => [600, () => write(DM, OWNER, `!notify {"title":"News","text":"Something happened","mention":["${OWNER}"]}`)],
  () => [600, () => write(DM, OWNER, '!ext_execute {"extension":"webhooks","tool":"webhook","arguments":{"action":"list"}}')],
  () => [300, () => sides.forEach(s => discord[s].emit('MESSAGE_UPDATE', { id: '1', channel_id: QUIET }))],
  () => [300, () => sides.forEach(s => discord[s].emit('CHANNEL_UPDATE', { id: QUIET, type: 0, guild_id: GUILD, name: 'renamed' }))],
  () => [2300, () => write(NEWS, '100000000000000005', '', { webhook_id: '1', embeds: [{ title: 'Build', description: 'passed', url: 'https://ci', fields: [{ name: 'time', value: '3s' }] }] })],
  () => [400, () => write(DM, OWNER, '', { type: 7 })],
  /** Once only, because TypeScript waits longer after every reconnect and never forgets it. */
  () => [2000, () => (reconnected ? undefined : ((reconnected = true), sides.forEach(s => { for (const w of discord[s].sockets) w.send('{"op":7}') })))],
]
/** Searches first, so both list the same tools. */
await (async () => { write(DM, OWNER, '!ext_search {"query":""}'); await settle(500) })()
if (args.peek) { for (const s of sides) { console.log(s, 'prompts', log[s].model.length); for (const m of log[s].model) console.log('   ', m.slice(-700)) } console.log(failures.join('\n')) }
if (args.capture) {
  /** Writes the tools' schemas for the Blood server, from what TypeScript shows. */
  write(DM, OWNER, '!task {"action":"spawn","tasks":[{"task":"!ext_search {\\"query\\":\\"\\"}"}]}')
  await settle(900)
  const lines = (all: string[], wanted: string) => { for (const t of all.toReversed()) for (const m of JSON.parse(t)) if (m.role === 'tool' && String(typeof m.content === 'string' ? m.content : m.content?.[0]?.text).includes(wanted)) return String(typeof m.content === 'string' ? m.content : m.content[0].text).split('\n').map(l => JSON.parse(l)); throw new Error('no ' + wanted) }
  const drop = (v: any[]) => v.filter(t => ['discord', 'webhooks', 'share'].includes(t.extension))
  writeFileSync(join(root, 'apps/server/features.json'), JSON.stringify({ chat: drop(lines(log.ts.model, '"tool":"webhook"')), task: drop(lines(log.ts.model, '"tool":"publish"')) }, null, 2) + '\n')
  console.log('features.json written')
}
for (let i = 0; i < Number(args.count ?? 14); i++) {
  const [quiet, act] = r.pick(step)()
  act()
  await settle(quiet)
}
/** Webhooks and shares through their dashboard calls and public addresses. */
const url_ = (s: Name, link: string) => new URL(link).pathname
const hook = await feature('create webhook', ['webhooks', 'manage', { action: 'create', name: ' deploys ' }], ['webhooks.create', { name: ' deploys ' }], v => ({ ...v, id: 0, url: v.url.replace(/[0-9a-f-]{36}/, 'ID') }))
await both(s => void learned[s].set(hook[s].payload.id, 'HOOK'))
await feature('bad webhook', ['webhooks', 'manage', { action: 'create', name: ' ' }], ['webhooks.create', { name: ' ' }])
await feature('list webhooks', ['webhooks', 'manage', { action: 'list' }], ['webhooks.list', {}], v => v.webhooks ?? v)
const visit = async (what: string, method: string, path: (s: Name) => string, body?: any) => {
  const got = await both(async s => {
    const q = await http(s, method, path(s), body, { cookie: '' })
    const text = Buffer.from(await q.arrayBuffer()).toString('latin1')
    return { status: q.status, text, headers: Object.fromEntries(['content-type', 'content-disposition', 'content-security-policy', 'x-content-type-options', 'cache-control', 'x-frame-options', 'referrer-policy', 'permissions-policy', 'allow'].map(k => [k, k === 'content-type' && !text && method !== 'HEAD' ? null : q.headers.get(k)?.toLowerCase() ?? null])) }
  })
  differ(`${method} ${what}`, plain('ts', got.ts), plain('blood', got.blood))
}
const hookPath = (s: Name) => url_(s, hook[s].payload.url)
await visit('webhook', 'GET', hookPath)
await visit('webhook', 'POST', hookPath, '{"a":"<b>"}')
await visit('unknown webhook', 'POST', () => '/e/webhooks/00000000-0000-4000-8000-000000000000', 'x')
await visit('odd webhook', 'POST', () => '/e/webhooks/../x', 'x')
await visit('unknown feature', 'GET', () => '/e/nothing/x')
await visit('discord', 'GET', () => '/e/discord/x')
await feature('disable webhook', ['webhooks', 'manage', { action: 'disable', id: 'X' }], ['webhooks.setEnabled', { id: 'X', enabled: false }])
await both(async s => (s === 'ts' ? ask(s, 'extensions.invoke', { id: 'webhooks', method: 'functions.call', args: { extension: 'webhooks', name: 'manage', arguments: { action: 'disable', id: hook.ts.payload.id } } }) : ask(s, 'webhooks.setEnabled', { id: hook.blood.payload.id, enabled: false })))
await visit('disabled webhook', 'POST', hookPath, 'x')
await settle(600)
/** The agent publishes from a task, and the page is opened by anyone. */
mkdirSync(join(home('ts'), 'data/workspace'), { recursive: true })
for (const s of sides) { mkdirSync(join(home(s), 'data/workspace'), { recursive: true }); writeFileSync(join(home(s), 'data/workspace/page.html'), '<h1>Hi</h1>') }
const inTask = (tool: string, input: any) => JSON.stringify({ action: 'spawn', tasks: [{ task: '!ext_execute ' + JSON.stringify({ extension: tool === 'publish' ? 'share' : 'webhooks', tool, arguments: input }) }] })
for (const [tool, input] of [['publish', { path: 'page.html' }], ['publish', { content: 'plain & simple', filename: 'my notes.md' }], ['publish', { path: '../agent.db' }], ['publish', {}], ['callback', { name: 'once' }], ['callback', { name: 'x', ttl_minutes: 0 }]] as const) {
  write(DM, OWNER, '!task ' + inTask(tool, input))
  await settle(900)
}
const links = await both(s => [...new Set(log[s].model.join('\n').match(/https:\/\/blob\.test\/e\/(share|webhooks)\/[0-9a-f-]{36}/g) ?? [])].filter(l => !l.includes(hook[s].payload.id)))
await both(s => links[s].forEach((l, i) => learned[s].set(l.slice(-36), 'LINK' + i)))
differ('links', String(links.ts.length), String(links.blood.length))
for (let i = 0; i < links.ts.length; i++) for (const method of links.ts[i]!.includes('/share/') ? ['GET', 'HEAD', 'POST'] : ['POST', 'POST']) await visit('link ' + i, method, s => url_(s, links[s][i]!), method === 'POST' ? 'done' : undefined)
/** The dashboard's list is new in Blood, so it is checked against the pages. */
const listed = await ask('blood', 'share.list')
differ('share list', '2 page.html 11 my_notes.md 14', `${listed.payload.items.length} ` + listed.payload.items.toSorted((a: any, b: any) => (a.name < b.name ? 1 : -1)).map((x: any) => x.name + ' ' + x.size).join(' '))
await ask('blood', 'share.remove', { id: listed.payload.items[0].id })
differ('removed share', '404', String((await http('blood', 'GET', new URL(listed.payload.items[0].url).pathname)).status))
await settle(1000)
/** People nobody answers, watched for the owner: a full batch, and a ping. */
for (let i = 0; i < 25; i++) write(GENERAL, STRANGER, `chatter ${i} ${i === 24 && seed % 2 ? 'urgent' : ''} ${'long text '.repeat(9)}`)
write(QUIET, STRANGER, `where is <@${OWNER}>?`)

await settle(1000)
/** The full batch goes within five seconds, and the ping after fifteen quiet ones. */
for (let i = 0; i < 300 && !sides.every(s => log[s].model.some(m => m.includes('extension:discord') && m.includes('where is'))); i++) await Bun.sleep(100)
await Bun.sleep(1500)
await settle(1500)
if (args.shots) await Bun.sleep(Number(args.shots))
await both(async s => { running[s].kill('SIGTERM'); await Promise.race([running[s].exited, Bun.sleep(5000)]); running[s].kill('SIGKILL') })

const compare = (what: string, a: string[], b: string[]) => { for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) { differ(`${what} ${i} of ${a.length} and ${b.length}`, a[i], b[i]); return } else compared++ }
/** Requests from different messages overlap, so their order is not fixed. */
const bag = (s: Name, lines: string[]) => lines.map(l => plain(s, l)).filter(l => !l.includes('/typing') && !/"path":"\/(guilds|users\/@me\/guilds)/.test(l)).sort()
compare('gateway frame', log.ts.gateway.map(l => plain('ts', l)), log.blood.gateway.map(l => plain('blood', l)))
const missing = (what: string, a: string[], b: string[]) => {
  const left = [...b]
  const only = a.filter(l => { const i = left.indexOf(l); if (i >= 0) left.splice(i, 1); else return true; return false })
  compared += a.length
  if (only.length || left.length) differ(`${what}: ${only.length} only in TypeScript, ${left.length} only in Blood`, only[0], left[0])
}
missing('discord requests', bag('ts', log.ts.discord), bag('blood', log.blood.discord))
missing('model prompts', bag('ts', log.ts.model), bag('blood', log.blood.model))
const [left, right] = sides.map(s => dump(join(home(s), 'data/agent.db')))
const parse = (o: any) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'string' && /^[{[]/.test(v) ? (() => { try { return JSON.parse(v) } catch { return v } })() : v]))
const absent = (v: any): any => (Array.isArray(v) ? v.map(absent) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && !(Array.isArray(x) && !x.length)).map(([k, x]) => [k, absent(x)])) : v)
for (const table of ['pending_events', 'inbox_pending', 'web_messages', 'destinations', 'memory_messages', 'messages', 'usage_events']) {
  const rows = (s: Name, d: any) => (d.out.get(table) ?? []).map((l: string) => plain(s, show(absent(parse(JSON.parse(l)))))).sort()
  missing('table ' + table, rows('ts', left), rows('blood', right))
}
const kv = (s: Name, d: any) => (d.out.get('extension_kv') ?? []).map((l: string) => JSON.parse(l)).filter((o: any) => o.extension_id === 'discord').map((o: any) => plain(s, show(parse(o)))).sort()
missing('settings', kv('ts', left), kv('blood', right))
for (const s of sides) { discord[s].stop(); void model[s].stop(true) }
console.log(`features ${seed}: ${compared} comparisons, ${log.ts.discord.length} Discord requests, ${log.ts.model.length} prompts, ${failures.length} differences`)
for (const f of failures.slice(0, Number(args.show ?? 6))) console.log('  ' + f)
if (!failures.length && !args.keep) rmSync(work, { recursive: true, force: true })
process.exit(failures.length ? 1 : 0)
