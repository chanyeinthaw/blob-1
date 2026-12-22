/** Connects both sides to the same MCP servers and uses them, then compares answers, traffic and saved sign-ins. */
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Database } from 'bun:sqlite'
import { ConfigProvider, Effect, Layer, Logger, PubSub } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { BunCrypto, BunServices } from '@effect/platform-bun'
import { mcp } from '@blob-1/mcp'
import { beginLogin, finishLogin } from '@blob-1/mcp/oauth'
import { Changes, Settings } from '@blob-1/shared'
import { Vault } from '@blob-1/secrets/vault'
import { sqliteLayer } from '@blob-1/storage/sqlite'
import { Random } from './calls.ts'
import { data, show } from './common.ts'
import { answer } from './mcp-server.ts'
import { spawnTool, type PlannedCall } from './sides.ts'

const args = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')))
const seed = Number(args.seed ?? 1)
const r = new Random(seed)
const work = join(data, 'mcp-' + seed)
rmSync(work, { recursive: true, force: true })
for (const side of ['ts', 'blood']) mkdirSync(join(work, side), { recursive: true })

type Side = 'ts' | 'blood'
const traffic: Record<Side, Record<string, string[]>> = { ts: {}, blood: {} }
/** Requests are numbered differently on each side, so numbers are left out. */
const strip = (m: any) => {
  const { id, ...rest } = m
  if (rest.params?.requestId) rest.params = {}
  return show(typeof id === 'string' ? { id, ...rest } : rest)
}
/** Which access tokens each side's provider accepts. A refresh makes a new one. */
const tokens: Record<Side, { valid: string; count: number; verifier?: string }> = { ts: { valid: 'none', count: 0 }, blood: { valid: 'none', count: 0 } }
const sessions: Record<Side, number> = { ts: 0, blood: 0 }
const server = Bun.serve({
  port: 0,
  idleTimeout: 60,
  async fetch(q) {
    const url = new URL(q.url)
    const [, side, mode, ...rest] = url.pathname.split('/') as [string, Side, string, ...string[]]
    const origin = url.origin
    const text = await q.text()
    const seen = (what: string) => (traffic[side][mode] ??= []).push(what)
    if (side !== 'ts' && side !== 'blood') {
      /** Well-known addresses start at the root, with the side later in the path. */
      const who = (rest.includes('blood') || mode.includes('blood') || url.pathname.includes('/blood') ? 'blood' : 'ts') as Side
      ;(traffic[who].wellknown ??= []).push(q.method + ' ' + url.pathname.replace(who, 'SIDE'))
      if (url.pathname.includes('oauth-protected-resource')) return Response.json({ resource: `${origin}/${who}/auth`, authorization_servers: [`${origin}/${who}/idp`], scopes_supported: ['a b', 'c&d'] })
      return Response.json({ issuer: `${origin}/${who}/idp`, registration_endpoint: `${origin}/${who}/idp/register`, authorization_endpoint: `${origin}/${who}/idp/authorize`, token_endpoint: `${origin}/${who}/idp/token` })
    }
    const state = tokens[side]
    if (mode === 'idp') {
      const body = rest[0] === 'token' ? show(Object.fromEntries(new URLSearchParams(text))) : show(JSON.parse(text))
      seen(`${q.method} ${rest[0]} ${q.headers.get('content-type')} ${body.replaceAll(side, 'SIDE').replace(/[0-9a-f]{64}/g, 'HEX')}`)
      if (rest[0] === 'register') return Response.json({ client_id: 'client-1', extra: 1 })
      const form = new URLSearchParams(text)
      if (form.get('code') === 'bad' || form.get('refresh_token') === 'gone') return new Response('no', { status: 400 })
      state.valid = 'token-' + ++state.count
      return Response.json({ access_token: state.valid, expires_in: 3600, ...(form.get('grant_type') === 'authorization_code' && { refresh_token: 'refresh-1' }) })
    }
    const headers = ['authorization', 'accept', 'mcp-protocol-version', 'content-type', 'x-extra'].map(h => q.headers.get(h)).join(' | ')
    seen(`${q.method} [${headers}] ${q.headers.has('mcp-session-id') ? 'session' : 'none'} ${text ? strip(JSON.parse(text)) : ''}`)
    if (mode === 'auth') {
      if (q.headers.get('authorization') !== 'Bearer ' + state.valid)
        return new Response('denied', { status: 401, headers: { 'www-authenticate': 'Bearer realm="x"' + (rest.length ? '' : `, resource_metadata="${origin}/.well-known/oauth-protected-resource/custom/${side}"`) } })
    }
    if (q.method !== 'POST') return new Response(null, { status: q.method === 'DELETE' ? 200 : 405 })
    if (mode === 'down') return new Response('x', { status: 503 })
    if (mode === 'jsonerror') return Response.json({ jsonrpc: '2.0', id: null, error: { code: -1, message: 'explained' } }, { status: 400 })
    if (mode === 'html') return new Response('<html>', { headers: { 'content-type': 'text/html' } })
    const m = JSON.parse(text)
    const reply = answer(mode, m)
    if (!reply) return new Response(null, { status: 202 })
    if (mode === 'expire' && m.method === 'tools/call') return new Response('gone', { status: 404 })
    if (mode === 'wrongid') reply.id = 999
    const extra: Record<string, string> = ['session', 'expire'].includes(mode) && m.method === 'initialize' ? { 'mcp-session-id': 'S' + ++sessions[side] } : {}
    if (mode !== 'sse' && mode !== 'cut') return Response.json(reply, { headers: extra })
    /** A stream that reports and asks first, arrives in small pieces, and stays open afterwards. */
    const lines = [': hello\n\n', 'event: message\nid: 1\ndata: {"jsonrpc":"2.0","method":"notifications/message","params":{}}\n\n', 'data: {"jsonrpc":"2.0","id":"ping-1","method":"ping"}\r\n\r\n', 'retry: 5\n\n']
    const last = JSON.stringify(reply)
    const cut = last.indexOf(',') + 1
    if (mode === 'sse' || m.method !== 'tools/call') lines.push(`data: ${last.slice(0, cut)}\ndata:${last.slice(cut)}\n\n`)
    const bytes = new TextEncoder().encode(lines.join(''))
    const stays = mode === 'sse'
    return new Response(
      new ReadableStream({
        async start(c) {
          for (let i = 0; i < bytes.length; i += 37) {
            c.enqueue(bytes.slice(i, i + 37))
            if (i % 111 === 0) await Bun.sleep(0)
          }
          if (!stays) c.close()
        },
      }),
      { headers: { 'content-type': 'text/event-stream; charset=utf-8' } },
    )
  },
})
const origin = `http://localhost:${server.port}`

const remote = ['plain', 'session', 'sse', 'cut', 'old', 'middle', 'ancient', 'refuse', 'bare', 'toolsonly', 'loop', 'down', 'jsonerror', 'html', 'wrongid', 'expire', 'auth']
const local = ['plain', 'old', 'exit', 'noise']
const list: PlannedCall[] = []
const add = (fn: string, ...a: any[]) => list.push({ fn, args: a })
const wait = () => add('wait')
const chosen = [...remote.filter(() => r.next() < 0.5).map(m => 'http-' + m), ...local.filter(() => r.next() < 0.4).map(m => 'stdio-' + m)]
if (r.next() < 0.6 && !chosen.includes('http-auth')) chosen.push('http-auth')
/** Added one at a time, because searches list servers in the order they connected. */
for (const id of chosen) {
  const [kind, mode] = id.split('-') as [string, string]
  if (kind === 'http') add('add', { id, transport: 'http', url: `SIDE/${mode}`, ...(r.next() < 0.5 && { headers: { 'X-Extra': 'yes', Authorization: 'Basic x' } }) })
  else add('add', { id, transport: 'stdio', command: 'bun', args: [join(import.meta.dir, 'mcp-server.ts'), mode], env: { TOKEN: 'secret' } })
  wait()
}
add('list')
const id = () => (r.next() < 0.1 ? 'nobody' : r.pick(chosen))
const input = (): [string, unknown] =>
  r.pick<() => [string, unknown]>([
    () => ['mcp_search', { query: r.pick(['', 'echo', 'ONE many', 'bulk 7', 'မင်္ဂလာပါ', 'nothing at all', 'http']), kind: r.pick([undefined, 'tools', 'resources', 'prompts']), server: r.pick([undefined, id()]), offset: r.pick([undefined, 0, 5, 10, 500]) }],
    () => ['mcp_call', { server: id(), name: r.pick(['echo', 'fail', 'image', 'later', 'bulk0', 'bulk5', 'missing']), arguments: r.pick([undefined, { text: '🎉' }, { n: 1.5, deep: { a: [null] } }]) }],
    () => ['mcp_call', { server: id(), tool: 'echo', arguments: r.pick([{ text: 'x' }, 'text', 5]) }],
    () => ['mcp_call', { server: id(), kind: 'prompt', name: r.pick(['greet', 'nope']), arguments: r.pick([{ who: 'you' }, { who: 5 }]) }],
    () => ['mcp_call', { server: id(), uri: r.pick(['file:///notes.txt', 'file:///none']) }],
    () => ['mcp_call', { server: id(), kind: 'resource' }],
  ])()
/** Signing in, then tokens that are revoked, run out, or cannot be renewed. Calls made together share one renewal. */
const signIn = () => {
  const use = JSON.stringify({ server: 'http-auth', name: 'echo', arguments: { text: 'hi' } })
  const step = (fn: string, ...a: any[]) => (add(fn, ...a), wait())
  step('login', 'good')
  for (let i = 0; i < 4; i++) {
    r.pick<() => void>([
      () => step('expire', 'revoke'),
      () => (step('expire', 'lapse'), step('reconnect', 'http-auth')),
      () => step('expire', 'gone'),
      () => step('login', 'good'),
    ])()
    if (r.next() < 0.5) step('burst', 'mcp_call', use, 2 + r.below(6))
    else step('tool', 'mcp_call', use)
  }
  add('list')
}
if (chosen.includes('http-auth')) signIn()
for (let i = 0; i < Number(args.count ?? 50); i++) {
  if (r.next() < 0.7) add('tool', ...input().map((x, n) => (n ? JSON.stringify(x) : x)))
  else
    r.pick<() => void>([
      () => add('list'),
      () => add('setEnabled', id(), r.next() < 0.6),
      () => add('reconnect', id()),
      () => add('remove', id()),
      () => add('logout', 'http-auth'),
      () => add('login', r.pick(['good', 'good', 'good', 'bad', 'state', 'issuer', 'denied'])),
      () => add('expire', r.pick(['revoke', 'revoke', 'lapse', 'gone'])),
      () => add('add', r.pick<unknown>([{ id: ' ', transport: 'http', url: 'http://x' }, { id: 'x', transport: 'http', url: 'ftp://x' }, { id: 'x', transport: 'http' }, { id: 'x', transport: 'stdio' }])),
    ])()
  wait()
}
add('list')

const settings = (side: Side) => ({ dataDir: join(work, side), workspace: join(work, side), skillsDir: work, publicUrl: null, extensionUrl: '' })
const base = (side: Side) => Layer.mergeAll(sqliteLayer(join(work, side)), FetchHttpClient.layer, BunServices.layer, BunCrypto.layer, Logger.layer([]), Layer.succeed(Settings, settings(side)), Layer.effect(Changes, PubSub.sliding<string>(16)), ConfigProvider.layer(ConfigProvider.fromUnknown({})))
/** Test controls that touch the provider or the saved sign-in directly, the same way for both sides. */
const control = (side: Side, what: string) => {
  if (what === 'revoke' || what === 'gone') tokens[side].valid = 'revoked'
}
/** Both sides share one key, so this process can read and write what either one encrypted. */
const vaultOf = (side: Side) => <A>(f: (v: any) => Effect.Effect<A, any, any>) => Effect.runPromise(Effect.gen(function* () { const v = yield* Vault; yield* v.unlock('app key', undefined, true); return yield* f(v) }).pipe(Effect.provide(Vault.layer.pipe(Layer.provideMerge(base(side)))), Effect.scoped) as Effect.Effect<A>)
const edit = async (side: Side, what: string) => {
  control(side, what)
  if (what === 'revoke') return
  await vaultOf(side)(v =>
    Effect.gen(function* () {
      const db = new Database(join(work, side, 'agent.db'))
      const row = db.query<{ credentials: string }, []>("select credentials from mcp_tokens where server='http-auth'").get()
      if (row) {
        const saved = JSON.parse(yield* v.open(row.credentials))
        if (what === 'lapse') saved.token_received_at -= 5000
        else saved.token_response.refresh_token = 'gone'
        db.query("update mcp_tokens set credentials=? where server='http-auth'").run(yield* v.seal(JSON.stringify(saved)))
      }
      db.close()
    }),
  )
}
const redirect = 'https://blob.test/oauth?x=1'
/** What the browser would do: read the sign-in page's address and come back with a code. */
const visit = (side: Side, kind: string, page: string) => {
  const query = new URL(page).searchParams
  ;(traffic[side].pages ??= []).push(page.replaceAll(origin + '/' + side, 'SIDE').replaceAll(encodeURIComponent(origin + '/' + side), 'SIDE').replace(/state=[0-9a-f]{64}/, 'state=HEX').replace(/code_challenge=[\w-]{43}/, 'code_challenge=B64'))
  if (kind === 'denied') return [null, null, null, 'access_denied']
  return [kind === 'bad' ? 'bad' : 'code-1', kind === 'state' ? 'other' : query.get('state'), kind === 'issuer' ? 'https://evil' : `${origin}/${side}/idp`, null]
}
const localise = (side: Side, a: any[]) => JSON.parse(JSON.stringify(a).replaceAll('SIDE', origin + '/' + side))

process.env.BLOB_1_APP_KEY = 'must not leak'
const reply = <A>(e: Effect.Effect<A, any, any>) =>
  e.pipe(Effect.map(ok => ({ ok: ok ?? null })), Effect.catchCause((c: any) => Effect.succeed({ error: String(c.reasons?.[0]?.error?.message ?? c) })))
const ts = (await Effect.runPromise(
  Effect.gen(function* () {
    yield* (yield* Vault).unlock('app key', undefined, true)
    const live = yield* mcp
    const o: any = live.operations
    const run: Record<string, (...a: any[]) => Effect.Effect<any, any, any>> = {
      wait: () => Effect.sleep(3).pipe(Effect.andThen(live.list), Effect.repeat({ while: l => l.servers.some(s => s.status === 'connecting') }), Effect.as(null)),
      list: () => live.list.pipe(Effect.map(l => l.servers)),
      add: p => o.add(p).pipe(Effect.as(null)),
      setEnabled: (id, enabled) => o.setEnabled({ id, enabled }).pipe(Effect.as(null)),
      reconnect: id => o.reconnect({ id }).pipe(Effect.as(null)),
      remove: id => o.remove({ id }).pipe(Effect.as(null)),
      logout: id => o.logout({ id }).pipe(Effect.as(null)),
      tool: (name, input) => live.execute(name, JSON.parse(input)),
      burst: (name, input, count) => Effect.all(Array.from({ length: count }, () => reply(live.execute(name, JSON.parse(input)) as any).pipe(Effect.map((x: any) => x.ok ?? 'error ' + x.error))), { concurrency: 'unbounded' }),
      expire: what => Effect.promise(() => edit('ts', what)),
      login: kind =>
        Effect.gen(function* () {
          const page = (yield* beginLogin('http-auth', redirect)).headers.location!
          const [code, state, iss, error] = visit('ts', kind, page)
          const query = new URLSearchParams(Object.entries({ code, state, iss, error }).filter((e): e is [string, string] => e[1] !== null))
          const id = yield* finishLogin(query)
          yield* live.reconnect(id)
          return id
        }),
    }
    return yield* Effect.forEach(list, ({ fn, args }) => reply(Effect.suspend(() => run[fn]!(...localise('ts', args)))))
  }).pipe(Effect.provide(Vault.layer.pipe(Layer.provideMerge(base('ts')))), Effect.scoped) as Effect.Effect<any[]>,
)) as any[]

/** Blood stays open between calls, because the browser and the provider act in between. */
await vaultOf('blood')(() => Effect.void)
const tool = spawnTool(join(work, 'blood'), 'mcp')
const call = (fn: string, ...a: any[]) => tool.call('server.' + fn, ...a)
await tool.call('vault.unlock', 'app key', null, false)
await call('start')
const blood: any[] = []
for (const { fn, args } of list) {
  if (fn === 'expire') {
    await edit('blood', args[0])
    blood.push({ ok: null })
  } else if (fn === 'login') {
    const page: any = await call('begin', 'http-auth', redirect)
    if ('error' in page) blood.push(page)
    else {
      const done: any = await call('finish', ...visit('blood', args[0], page.ok))
      if ('ok' in done) await call('reconnect', done.ok)
      blood.push(done)
    }
  } else blood.push(await call(fn, ...localise('blood', args)))
}
await tool.close()
await Bun.sleep(30)
server.stop(true)

/** Schema and connection errors are worded by the libraries. MCP's own messages must match. */
const own = /^(MCP (?!sign-in (failed|discovery))|Server|Unknown MCP|Unknown or expired|Invalid server|Missing|Go away|bad arguments|Not found|explained|access_denied|OAuth issuer mismatch|HTTP MCP|Unsupported|No matching)/
/** TypeScript turns the bytes of an image into an object with one number per byte. Blood keeps the base64 text. */
const bytes = (key: string, v: any) =>
  /** TypeScript also spells out the hints a tool left to their defaults. */
  key === 'annotations' ? { destructiveHint: true, idempotentHint: false, openWorldHint: true, readOnlyHint: false, ...v } :
  (v && typeof v === 'object' && !Array.isArray(v) && '0' in v ? Buffer.from(Object.values(v) as number[]).toString('base64') : v)
const plain = (fn: string, side: Side, v: any) => {
  const clean = (s: string) => s.replaceAll(origin + '/' + side, 'SIDE').replace(/(sign-in again: )(?!MCP HTTP).*/, '$1…')
  if ('error' in v) return own.test(v.error) ? 'error ' + clean(v.error) : 'error'
  if (fn === 'tool') return v.ok.split('\n').map((l: string) => (l.startsWith('{') ? clean(show(JSON.parse(l, bytes))) : l)).join('\n')
  /** When renewing fails, TypeScript cuts off the calls that wait for it, and Blood tells each the reason. */
  if (fn === 'burst') return show(v.ok.map((x: string) => (x.startsWith('{') ? show(JSON.parse(x)) : x.replace(/^error MCP (client scope closed|server needs sign-in again: .*)$/s, 'error MCP renewal'))).sort())
  if (fn === 'list') return clean(show(v.ok.map((s: any) => ({ ...s, error: s.error === undefined ? undefined : own.test(s.error) ? clean(s.error) : 'error' }))))
  return show(v.ok)
}
/** Without the notes that TypeScript sends about calls it cut off. */
const steady = (lines: string[] = [], mode: string) => {
  const kept = lines.filter(l => !l.includes('notifications/cancelled'))
  /** How many of several calls still use the old token depends on timing. The refreshes themselves are `idp` traffic. */
  return (mode === 'auth' ? [...new Set(kept)] : kept).join('\n')
}
const failures: string[] = []
const differ = (what: string, a: string, b: string, note = '') => {
  if (a === b) return
  let from = 0
  while (a[from] === b[from]) from++
  from = Math.max(0, from - 100)
  failures.push(`${what}\n    ts    ${a.slice(from, from + 260)}\n    blood ${b.slice(from, from + 260)} ${note}`)
}
list.forEach((c, i) => differ(`#${i} ${c.fn}(${JSON.stringify(c.args).slice(0, 170)})`, plain(c.fn, 'ts', ts[i]), plain(c.fn, 'blood', blood[i]), `| ${ts[i].error ?? ''} | ${blood[i].error ?? ''}`))
for (const mode of new Set([...Object.keys(traffic.ts), ...Object.keys(traffic.blood)])) differ('traffic ' + mode, steady(traffic.ts[mode], mode), steady(traffic.blood[mode], mode))
for (const mode of local) {
  const [a, b] = (['ts', 'blood'] as const).map(side => {
    const file = join(work, side, `stdio-${mode}.log`)
    return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map(l => (l.startsWith('{') ? strip(JSON.parse(l)) : l)).join('\n') : 'none'
  })
  differ('stdio ' + mode, a!, b!)
}
const failed = ts.filter(x => 'error' in x).length
if (args.coverage) {
  const all = Object.entries(traffic.blood).flatMap(([mode, lines]) => lines.map(l => mode + ' ' + l))
  const count = (what: RegExp) => all.filter(l => what.test(l)).length
  console.log(`coverage registered=${count(/idp POST register/)} signed-in=${count(/"grant_type":"authorization_code"/)} refreshed=${count(/"grant_type":"refresh_token"/)} closed=${count(/DELETE/)} pings-answered=${count(/"result":\{\}/)} expired=${blood.filter(x => x.error === 'MCP session expired').length} old-versions=${count(/2025-0[36]/)}`)
}
console.log(`mcp ${seed}: ${chosen.length} servers, ${list.length} calls, ${failed} expected errors, ${Object.values(traffic.ts).flat().length} requests, ${failures.length} differences`)
for (const f of failures.slice(0, Number(args.show ?? 6))) console.log('  ' + f)
if (!failures.length) rmSync(work, { recursive: true, force: true })
process.exit(failures.length ? 1 : 0)
