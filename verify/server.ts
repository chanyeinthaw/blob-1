/**
 * Runs both real servers on the same data and sends them the same requests and dashboard calls.
 * Replies, pushed changes and the final databases must match.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Random } from './calls.ts'
import { data, dropHalfEmoji, dump, show } from './common.ts'

const args = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')))
const seed = Number(args.seed ?? 1)
const r = new Random(seed)
const work = join(data, 'server-' + seed)
rmSync(work, { recursive: true, force: true })
const root = join(import.meta.dir, '..')
type Name = 'ts' | 'blood'
const sides: Name[] = ['ts', 'blood']
/** Paths of one length, because prompts count them. */
const home = (s: Name) => join(work, s === 'ts' ? 'typed' : s)

/** A model that answers from the request alone. */
const model = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  async fetch(q) {
    if (new URL(q.url).pathname.endsWith('/models')) return Response.json({ data: [{ id: 'm', context_window: 200000 }, { id: 'small', context_window: 32000 }] })
    const body: any = await q.json()
    const said = JSON.stringify(body).includes('short title') ? 'A title' : 'You said something 🎉'
    if (!body.stream) return Response.json({ id: 'x', object: 'chat.completion', created: 1, model: 'm', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: said } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
    const chunk = (o: any) => 'data: ' + JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', ...o }) + '\n\n'
    return new Response(chunk({ choices: [{ index: 0, delta: { role: 'assistant', content: said }, finish_reason: null }] }) + chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + chunk({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }) + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
  },
})

const commands: Record<Name, string[]> = { ts: ['bun', '--no-env-file', join(root, 'apps/server/src/main.ts')], blood: [join(root, 'apps/server/bin/blob-1')] }
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const start = async (s: Name) => {
  const dir = home(s)
  mkdirSync(join(dir, 'skills/found'), { recursive: true })
  writeFileSync(join(dir, 'skills/found/SKILL.md'), '---\nname: found\ndescription: Found on disk\n---\nHello')
  mkdirSync(join(dir, 'data/docs/files'), { recursive: true })
  writeFileSync(join(dir, 'data/docs/files/' + 'a'.repeat(32) + '.png'), png)
  writeFileSync(join(dir, 'data/docs/files/' + 'b'.repeat(32) + '.bin'), 'binary')
  const port = 20000 + ((seed * 4 + (s === 'ts' ? 0 : 1) + (process.pid % 1000) * 8) % 30000)
  const ready = join(dir, 'ready')
  const p = Bun.spawn([...commands[s], '--data-dir', join(dir, 'data'), '--skills-dir', join(dir, 'skills'), 'serve', '--web', '127.0.0.1:' + port, '--public-url', 'https://blob.test/'], { env: { PATH: process.env.PATH!, HOME: dir, BLOB_1_READY_FILE: ready }, stdout: Bun.file(join(dir, 'out.txt')), stderr: Bun.file(join(dir, 'err.txt')) })
  for (let i = 0; !(await Bun.file(ready).exists()); i++) {
    if (i > 400 || p.exitCode !== null) throw new Error(s + ' did not start: ' + (await Bun.file(join(dir, 'err.txt')).text()).slice(-500))
    await Bun.sleep(25)
  }
  return { p, url: 'http://127.0.0.1:' + port, dir }
}
const both = async <T>(f: (s: Name) => Promise<T>) => {
  const [ts, blood] = await Promise.all(sides.map(f))
  return { ts: ts!, blood: blood! }
}
const server = await both(start)
let compared = 0
const failures: string[] = []
const learned: Record<Name, Map<string, string>> = { ts: new Map(), blood: new Map() }
const learn = (s: Name, kind: string, ids: string[]) => ids.forEach(id => { if (!learned[s].has(id)) learned[s].set(id, `${kind}#${[...learned[s].values()].filter(v => v.startsWith(kind + '#')).length}`) })
const known = (s: Name, name: string) => [...learned[s]].find(([, v]) => v === name)?.[0] ?? name
const plain = (s: Name, v: unknown) => {
  let text = typeof v === 'string' ? v : show(v)
  for (const [id, name] of learned[s]) text = text.replaceAll(id, name)
  return dropHalfEmoji(text.replaceAll(home(s), 'HOME').replaceAll(server[s].url, 'URL'))
    .replace(/\b1[789]\d{8}\b/g, 'T')
    .replace(/req_[0-9a-f]{48}/g, 'REQ')
    .replace(/202\d-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, 'NOW')
}
const differ = (what: string, a: string, b: string) => {
  compared++
  if (a === b) return
  let i = 0
  while (a[i] === b[i]) i++
  i = Math.max(0, i - 100)
  failures.push(`${what}\n    ts    ${a.slice(i, i + 320)}\n    blood ${b.slice(i, i + 320)}`)
}

const cookies: Record<Name, string> = { ts: '', blood: '' }
/** Headers that carry meaning. The rest is up to the HTTP library. */
const kept = ['content-type', 'cache-control', 'content-disposition', 'x-content-type-options', 'location', 'content-encoding', 'access-control-allow-origin', 'access-control-allow-methods', 'access-control-allow-headers']
const http = async (what: string, method: string, path: string, o: { body?: any; headers?: Record<string, string>; signed?: boolean; loose?: boolean } = {}) => {
  const got = await both(async s => {
    const q = await fetch(server[s].url + path.replace(/ID\((.*?)\)/g, (_, n) => known(s, n)), { method, body: o.body, redirect: 'manual', headers: { ...o.headers, ...(o.signed === false ? {} : { cookie: cookies[s] }) } })
    const raw = await q.text()
    const set = q.headers.get('set-cookie')
    if (set) cookies[s] = set.split(';')[0]!
    const attributes = set?.split(/;\s*/).slice(1).filter(a => !/^expires/i.test(a)).map(a => a.toLowerCase()).sort()
    const type = q.headers.get('content-type')?.toLowerCase().replace(/;\s*charset=utf-8/, '') ?? null
    return { status: q.status, body: raw, headers: Object.fromEntries(kept.map(k => [k, k === 'content-type' ? (raw ? type : null) : q.headers.get(k)])), attributes }
  })
  const shape = (s: Name) => plain(s, o.loose ? { status: got[s].status >= 400 && got[s].status < 500 ? 4 : got[s].status } : { ...got[s], body: got[s].body.replace(/"token":"\w+"/, '"token"') })
  differ(`${method} ${path} ${what}`, shape('ts'), shape('blood'))
  return got
}

await http('before setup', 'GET', '/api/session')
await http('before setup', 'POST', '/api/login', { body: '{"password":"x"}' })
await http('before setup', 'GET', '/ws')
await http('bad body', 'POST', '/api/setup', { body: '{"password":5}', loose: true })
await http('empty password', 'POST', '/api/setup', { body: '{"password":" ","appKey":"key"}' })
await http('', 'POST', '/api/setup', { body: '{"password":"secret","appKey":"key"}' })
await http('again', 'POST', '/api/setup', { body: '{"password":"secret","appKey":"key"}' })
await http('', 'GET', '/api/session')
await http('no cookie', 'GET', '/api/session', { signed: false })
await http('bad key', 'POST', '/api/unlock', { body: '{"appKey":"nope"}' })
await http('', 'POST', '/api/unlock', { body: '{"appKey":"key"}' })
await http('wrong', 'POST', '/api/login', { body: '{"password":"nope"}' })
await http('', 'POST', '/api/login', { body: '{"password":"secret"}' })
for (const p of ['/', '/inbox/5', '/index.html', '/sw.js', '/manifest.webmanifest', '/blob-icon.svg', '/pwa-192.png', '/missing.js', '/../x.txt', '/web-bundle.json', '/api/none', '/secret/x', '/reveal/x']) await http('', 'GET', p, { headers: { 'accept-encoding': 'identity' } })
await http('compressed', 'HEAD', '/index.html', { headers: { 'accept-encoding': 'gzip, br' } })
await http('desktop', 'OPTIONS', '/api/login', { headers: { origin: 'blob1://app' } })
await http('desktop', 'GET', '/api/session', { headers: { origin: 'blob1://app' } })
await http('stranger', 'GET', '/api/session', { headers: { origin: 'https://evil.test' } })
const image = (await http('', 'POST', '/api/images', { body: png })).ts.body
await http('bad', 'POST', '/api/images', { body: 'hello', loose: true })
await http('', 'GET', '/api/images/' + image)
await http('unsigned', 'GET', '/api/images/' + image, { signed: false })
await http('', 'DELETE', '/api/images/' + image)
await http('missing', 'GET', '/api/images/0000000000000000.png', { loose: true })
await http('escape', 'GET', '/api/images/..%2f..%2fagent.db', { loose: true })
for (const q of ['', '?download=1', '?download=1&name=my%20file.png', '?name=x.png', "?download=1&name=..%5C..%2Fa%22b%0Ac%C3%A9.png"]) for (const id of ['a'.repeat(32) + '.png', 'b'.repeat(32) + '.bin']) await http('', 'GET', '/api/files/' + id + q)
await http('bad', 'GET', '/api/files/nope', { loose: true })

interface Client { ws: WebSocket; waiting: Map<string, (v: any) => void>; topics: string[] }
const connect = (s: Name) =>
  new Promise<Client>((resolve, reject) => {
    const ws = new WebSocket(server[s].url.replace('http', 'ws') + '/ws?changes=1', { headers: { cookie: cookies[s] } } as any)
    const c: Client = { ws, waiting: new Map(), topics: [] }
    ws.onmessage = e => {
      const f = JSON.parse(String(e.data))
      if (f.type === 'changed') c.topics.push(f.topic)
      else (c.waiting.get(f.id)?.(f), c.waiting.delete(f.id))
    }
    ws.onopen = () => resolve(c)
    ws.onerror = () => reject(new Error(s + ' refused the socket'))
  })
const client = await both(connect)
let next = 0
const swap = (s: Name, v: any) => JSON.parse(JSON.stringify(v).replace(/ID\((.*?)\)/g, (_, n) => known(s, n)))
const ask = (s: Name, type: string, payload: any) =>
  new Promise<any>((resolve, reject) => {
    const id = String(++next)
    client[s].waiting.set(id, resolve)
    client[s].ws.send(JSON.stringify({ id, type, payload: swap(s, payload) }))
    setTimeout(() => reject(new Error(`${s} did not answer ${type}`)), 15000)
  })
/** Schemas word their errors differently from the port's own checks. */
const worded = (m: string) => (m === 'Failed to execute statement' ? 'Database error' : m.startsWith('Unknown time zone ') ? m.replace('Unknown time zone ', 'Invalid time zone: ') : /^(Expected|Missing key|Unexpected|Invalid (arguments|data)|\{|SchemaError)/.test(m) || /at \[/.test(m) ? 'invalid' : m)
const sameError = new Set(['invalid'])
const strip = (type: string, p: any) => {
  if (type === 'skills.list') return { skills: p.skills.filter((x: any) => x.name !== 'extension-dev').sort((a: any, b: any) => (a.name < b.name ? -1 : 1)) }
  return p
}
const absent = (v: any): any => (Array.isArray(v) ? v.map(absent) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && x !== undefined && !(Array.isArray(x) && !x.length)).map(([k, x]) => [k, absent(x)])) : v)
const call = async (type: string, payload: any = {}) => {
  const got = await both(s => ask(s, type, payload))
  for (const s of sides) {
    const p = got[s].payload
    if (type === 'schedules.get' && p) (learn(s, 'schedule', p.schedules.map((x: any) => x.id)), learn(s, 'watch', p.watches.map((x: any) => x.id)))
    if (type === 'push.status' && p) learn(s, 'vapid', [p.publicKey])
  }
  const shape = (s: Name) => {
    const f = got[s]
    if (f.ok) return plain(s, { ok: absent(strip(type, f.payload)) })
    return worded(f.error)
  }
  let [a, b] = [shape('ts'), shape('blood')]
  if (sameError.has(a) && !got.blood.ok) b = a
  differ(`#${next} ${type}(${JSON.stringify(payload)?.slice(0, 150)}) ${got.ts.error ?? ''} | ${got.blood.error ?? ''}`, a, b)
  return got
}

const base = `http://127.0.0.1:${model.port}/v1`
const maybe = <T>(p: number, f: () => T) => (r.next() < p ? f() : undefined)
const text = () => r.pick(['hello', 'Do <this> & that', 'မြန်မာ 🎉', '', ' '])
const name = () => r.pick(['TOKEN', 'other.name', 'bad name', '', 'x'])
const provider = () => r.pick(['p', 'q', 'none'])
const modelName = () => r.pick(['m', 'small', 'zz'])
const reasoning = () => r.pick([undefined, 'off', 'high', 'huge'])
const id = () => r.pick([1, 2, 3, 5, 99, 'x', null, 1.5])
const options: (() => [string, any?])[] = [
  () => ['general.get'], () => ['general.setInstructions', { text: text() }], () => ['general.resetInstructions'], () => ['general.setAutoRespond', { enabled: r.pick([true, false, 'x']) }],
  () => ['general.setTimezone', { timezone: r.pick(['Asia/Tokyo', 'UTC', 'Nowhere/X', 'Europe/Paris', 5]) }],
  () => ['usage.get', { days: r.pick([undefined, 1, 30, 9999, 0]) }],
  () => ['schedules.get'], () => ['schedules.add', { text: text(), kind: r.pick(['at', 'cron', 'odd']), when: r.pick(['2099-01-01T09:00', '0 9 * * 1', 'junk']), timezone: r.pick([null, 'Asia/Yangon', 'Bad/Zone']) }],
  () => ['schedules.remove', { id: r.pick(['ID(schedule#0)', 'ID(schedule#1)', 'zz']) }], () => ['schedules.occurrences', { from: 4070908800, to: 4070908800 + 86400 * 20 }],
  () => ['watches.add', { text: text(), until: r.pick([null, '2099-01-01T09:00', 'junk']) }], () => ['watches.remove', { id: r.pick(['ID(watch#0)', 'zz']) }],
  () => ['checkin.set', { every: r.pick([3600, 60]), days: r.pick([['mon', 'fri'], [], ['odd']]), startHour: 9, endHour: 17, discordInbox: r.next() < 0.5 }], () => ['checkin.clear'],
  () => ['skills.list'], () => ['skills.read', { name: r.pick(['found', 'nope']) }], () => ['skills.adopt', { name: r.pick(['found', 'nope']) }], () => ['skills.setMode', { name: 'found', mode: r.pick(['both', 'chat', 'task', 'off', 'odd']) }], () => ['skills.remove', { name: r.pick(['nope', 'nope', 'found']) }],
  () => ['backups.get'], () => ['backups.set', { enabled: false, endpoint: r.pick(['http://127.0.0.1:1', 'junk']), region: 'auto', bucket: 'b', prefix: '', accessKeyId: 'a', secretAccessKey: maybe(0.7, () => 's'), pathStyle: true, every: 10, keep: 3 }], () => ['backups.disable'],
  () => ['mcp.list'], () => ['mcp.add', { id: r.pick(['s', '']), transport: r.pick(['stdio', 'http', 'odd']), enabled: false, command: maybe(0.6, () => 'cat'), args: maybe(0.5, () => ['-n']), env: maybe(0.5, () => ({ A: r.pick(['1', 2 as any]) })), url: maybe(0.6, () => r.pick(['http://127.0.0.1:1/mcp', 'junk'])) }], () => ['mcp.setEnabled', { id: 's', enabled: false }], () => ['mcp.logout', { id: 's' }], () => ['mcp.remove', { id: r.pick(['s', 'none']) }],
  () => ['providers.list'], () => ['providers.add', { id: r.pick(['q', '', 'r']), api: r.pick(['responses', 'completions', 'opencode-go', 'decision', 'odd']), baseUrl: r.pick([base, 'junk']), apiKey: maybe(0.5, () => 'k'), models: maybe(0.6, () => ['a', 'b']) }], () => ['providers.setApi', { id: 'q', api: r.pick(['responses', 'odd']) }], () => ['providers.setKey', { id: 'q', apiKey: 'zz' }], () => ['providers.clearKey', { id: 'q' }], () => ['providers.remove', { id: provider() }], () => ['providers.refresh', { id: r.pick(['p', 'none']) }],
  () => ['models.get'], () => ['models.setUtility', { provider: maybe(0.8, provider), model: maybe(0.8, modelName), reasoning: reasoning() }], () => ['models.setCompaction', { provider: maybe(0.8, provider), model: maybe(0.8, modelName), reasoning: reasoning() }], () => ['models.setDecision', { provider: maybe(0.8, provider), model: maybe(0.8, modelName) }], () => ['models.setLimit', { provider: 'p', model: 'm', limit: r.pick([null, 1000, 'x']) }], () => ['models.setEnabled', { provider: 'p', model: modelName(), enabled: r.next() < 0.5 }], () => ['models.setImages', { provider: 'p', model: 'm', images: r.next() < 0.8 }],
  () => ['secrets.list'], () => ['secrets.set', { name: name(), value: text() }], () => ['secrets.remove', { name: name() }], () => ['secrets.requestLink', { name: name(), label: maybe(0.5, text) }],
  () => ['security.setPassword', { currentPassword: 'wrong', newPassword: 'x' }], () => ['security.rekey', { currentKey: 'wrong', newKey: 'x' }],
  () => ['chat.history', { before: maybe(0.3, () => 5), limit: maybe(0.3, () => 2) }], () => ['chat.thread', { threadId: id(), limit: maybe(0.3, () => 2) }], () => ['chat.markRead', { threadId: r.pick([null, 1, 'x']), upToId: id(), dismiss: maybe(0.3, () => true) }], () => ['chat.unread'],
  () => ['inbox.list', { status: r.pick([undefined, 'open', 'done', 'all', 'odd']), query: maybe(0.3, () => 'e'), limit: maybe(0.3, () => 2) }], () => ['inbox.get', { id: id() }], () => ['inbox.seen', { id: id() }], () => ['inbox.read', { id: id() }], () => ['inbox.reopen', { id: id() }], () => ['inbox.readAll'],
  () => ['push.status'], () => ['push.subscribe', { endpoint: r.pick(['http://127.0.0.1:1/x', '']), p256dh: 'a', auth: 'b' }], () => ['push.unsubscribe', { endpoint: 'http://127.0.0.1:1/x' }], () => ['push.setInactiveTimeout', { seconds: r.pick([60, 300, 61]) }],
  () => ['nothing.here'], () => ['nonsense'],
]
await call('providers.add', { id: 'p', api: 'completions', baseUrl: base, apiKey: 'k', models: ['m', 'small'] })
await call('providers.refresh', {})
await call('models.setMain', { provider: 'p', model: 'm', reasoning: 'low' })
await call('models.setImages', { provider: 'p', model: 'm', images: true })
/** Sends a message and waits until both agents are done with it. */
const talk = async (payload: any) => {
  const sent = await call('chat.send', payload)
  if (!sent.ts.ok) return
  const quiet = await both(async s => {
    for (let still = 0, i = 0; still < 8 && i < 400; i++) {
      await Bun.sleep(25)
      const h = await ask(s, 'chat.history', {})
      still = h.payload.typingUntil === null && !h.payload.working ? still + 1 : 0
    }
    return true
  })
  void quiet
  await call('chat.history')
}
await talk({ text: 'hello', images: [image] })
for (let i = 0; i < Number(args.count ?? 110); i++) {
  if (i % 28 === 9) await talk({ text: r.pick(['hello again', 'မင်္ဂလာပါ']), threadId: r.pick([undefined, 1]), quoteId: r.pick([undefined, 1]) })
  else await call(...(r.pick(options)() as [string, any]))
}
await call('chat.send', { text: '', images: ['0000000000000000.png'] })
await call('push.test')
/** A secret request, opened and answered in a browser without a session. */
const link = await both(async s => (await ask(s, 'secrets.requestLink', { name: 'ASKED', label: 'A <b> & c' })).payload.url as string)
const page = async (method: string, body?: string) => {
  const got = await both(async s => { const q = await fetch(server[s].url + new URL(link[s]).pathname, { method, body, headers: { 'content-type': 'application/x-www-form-urlencoded' } }); return { status: q.status, body: await q.text() } })
  differ('secret page ' + method + ' ' + body, plain('ts', got.ts.status === 400 ? 400 : got.ts), plain('blood', got.blood.status === 400 ? 400 : got.blood))
}
await page('GET'); await page('PUT'); await page('POST', 'value='); await page('POST', 'value=a+b%26%F0%9F%8E%89'); await page('POST', 'value=again'); await page('GET')
await Bun.sleep(600)
await call('chat.history'); await call('secrets.list'); await call('schedules.get'); await call('models.get')
await call('security.setPassword', { currentPassword: 'secret', newPassword: 'changed' })
await Bun.sleep(100)
/** Changing the password ends every session, which closes the socket on the next call. */
const closed = await both(s => new Promise<number>(resolve => { client[s].ws.onclose = e => resolve(e.code); client[s].ws.send('{"id":"z","type":"general.get"}'); setTimeout(() => resolve(0), 3000) }))
differ('socket closes', String(closed.ts), String(closed.blood))
await http('old session', 'GET', '/api/session')
await http('', 'POST', '/api/login', { body: '{"password":"changed"}' })
await http('', 'POST', '/api/logout')
const topics = (s: Name) => [...new Set(client[s].topics)].filter(t => t !== 'extensions').sort().join(' ')
differ('changed topics', topics('ts'), topics('blood'))
await both(async s => { server[s].p.kill('SIGTERM'); await Promise.race([server[s].p.exited, Bun.sleep(6000)]); server[s].p.kill('SIGKILL') })
model.stop(true)

const encrypted = /^(app_key|web_sessions|push_vapid|dashboard_password|extension.*|builtin.*|secret_requests)$/
const tidy = (table: string, o: any) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'string' && v.startsWith('enc:v1:') ? 'SEALED' : /^(password|hash|salt|canary)$/.test(k) && table !== 'skills' ? 0 : typeof v === 'string' && /^[{[]/.test(v) ? absent(JSON.parse(v)) : v]))
const [left, right] = sides.map(s => dump(join(home(s), 'data/agent.db')))
for (const [table, rows] of left!.out) {
  if (encrypted.test(table)) continue
  const steady = (s: Name, all: string[] = []) => all.map(l => JSON.parse(l)).filter(o => !(table.startsWith('skill') && (o.name ?? o.skill) === 'extension-dev')).map(o => plain(s, tidy(table, o))).sort().join('\n')
  differ('table ' + table, steady('ts', rows), steady('blood', right!.out.get(table)))
}
console.log(`server ${seed}: ${compared} comparisons, ${failures.length} differences`)
for (const f of failures.slice(0, Number(args.show ?? 6))) console.log('  ' + f)
if (!failures.length && !args.keep) rmSync(work, { recursive: true, force: true })
process.exit(failures.length ? 1 : 0)
