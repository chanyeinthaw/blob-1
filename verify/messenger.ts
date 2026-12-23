/** Uses the web chat, the inbox, a made-up messenger and web push on both sides, then compares everything. */
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Database } from 'bun:sqlite'
import { Clock, ConfigProvider, Effect, Layer, Logger, PubSub, Queue } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { BunCrypto, BunServices } from '@effect/platform-bun'
import { Language } from '@blob-1/llm'
import { webMessenger, receiveWebMessage } from '@blob-1/messenger'
import { makeRegistry } from '@blob-1/messenger/registry'
import { Presence, PresenceLive } from '@blob-1/messenger/presence'
import * as web from '@blob-1/messenger/web'
import { testWebPush, webPushStatus } from '@blob-1/messenger/push'
import { Changes, problem, Settings } from '@blob-1/shared'
import { Vault } from '@blob-1/secrets/vault'
import { sqliteLayer } from '@blob-1/storage/sqlite'
import { Random } from './calls.ts'
import { data, dropHalfEmoji, dump, show } from './common.ts'
import { fakeAnswer } from './fake.ts'
import { runBlood, type PlannedCall } from './sides.ts'
void webMessenger

const args = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')))
const seed = Number(args.seed ?? 1)
const r = new Random(seed)
const maybe = <T>(p: number, make: () => T) => (r.next() < p ? make() : undefined)
const work = join(data, 'messenger-' + seed)
rmSync(work, { recursive: true, force: true })
const b64 = (b: ArrayBuffer | Uint8Array) => Buffer.from(b as Uint8Array).toString('base64url')

/** Browsers with real keys, so the messages can be opened again. */
const browsers = await Promise.all(
  ['ok', 'gone', 'down'].map(async name => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
    return { name, pair, p256dh: new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)), auth: crypto.getRandomValues(new Uint8Array(16)) }
  }),
)
const hkdf = async (salt: Uint8Array, secret: Uint8Array, info: Uint8Array, bits: number) =>
  new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: salt as any, info: info as any }, await crypto.subtle.importKey('raw', secret as any, 'HKDF', false, ['deriveBits']), bits))
const text8 = (s: string) => new TextEncoder().encode(s)
const open = async (b: (typeof browsers)[number], body: Uint8Array) => {
  const [salt, size, sender, sealed] = [body.slice(0, 16), new DataView(body.buffer, body.byteOffset).getUint32(16), body.slice(21, 21 + body[20]!), body.slice(21 + body[20]!)]
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: await crypto.subtle.importKey('raw', sender, { name: 'ECDH', namedCurve: 'P-256' }, false, []) }, b.pair.privateKey, 256))
  const key = await hkdf(b.auth, secret, Buffer.concat([text8('WebPush: info\0'), b.p256dh, sender]), 256)
  const [content, nonce] = [await hkdf(salt, key, text8('Content-Encoding: aes128gcm\0'), 128), await hkdf(salt, key, text8('Content-Encoding: nonce\0'), 96)]
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, await crypto.subtle.importKey('raw', content, 'AES-GCM', false, ['decrypt']), sealed))
  return { size, last: plain.at(-1), text: new TextDecoder().decode(plain.slice(0, -1)) }
}
const pushes: Record<'ts' | 'blood', string[]> = { ts: [], blood: [] }
let side: 'ts' | 'blood' = 'ts'
const service = Bun.serve({
  port: 0,
  async fetch(q) {
    const b = browsers.find(x => q.url.endsWith('/' + x.name))!
    const opened = await open(b, new Uint8Array(await q.arrayBuffer()))
    const [, token, key] = /^vapid t=(.+), k=(.+)$/.exec(q.headers.get('authorization')!)!
    const [head, claims, signature] = token!.split('.') as [string, string, string]
    const verified = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, await crypto.subtle.importKey('raw', Buffer.from(key!, 'base64url'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']), Buffer.from(signature, 'base64url'), text8(head + '.' + claims))
    const c = JSON.parse(Buffer.from(claims, 'base64url').toString())
    const soon = Math.abs(c.exp - at - 43200) < 250
    pushes[side].push(show({ to: b.name, opened, verified, soon, aud: c.aud === new URL(q.url).origin, sub: c.sub, head: Buffer.from(head, 'base64url').toString(), headers: ['ttl', 'urgency', 'content-encoding', 'content-type'].map(h => q.headers.get(h)) }))
    return new Response(b.name, { status: b.name === 'ok' ? 201 : b.name === 'gone' ? 410 : 500 })
  },
})
const push = `http://localhost:${service.port}`

const png = (await new Bun.Image(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')).resize(40, 20).png().bytes()) as Uint8Array
const wide = (await new Bun.Image(png as any).resize(2000, 900).jpeg({ quality: 60 }).bytes()) as Uint8Array
const prepare = (dir: string) => {
  mkdirSync(join(dir, 'workspace/sub'), { recursive: true })
  const at = (n: string) => join(dir, 'workspace', n)
  writeFileSync(at('note.txt'), 'hello')
  writeFileSync(at('sub/pic.png'), png)
  writeFileSync(at('fake.png'), 'not an image')
  writeFileSync(at('data'), 'x')
  writeFileSync(at('big.bin'), Buffer.alloc(10 * 1024 * 1024 + 1))
  writeFileSync(join(dir, 'outside.txt'), 'no')
  symlinkSync(join(dir, 'outside.txt'), at('escape.txt'))
}

let at = 1.79e9
const list: PlannedCall[] = []
const add = (fn: string, ...a: any[]) => list.push({ fn, args: JSON.parse(JSON.stringify(a)) })
const words = ['hello', 'Deploy the *server*', 'မင်္ဂလာပါ', '🎉🎉', '[share:nope]', '# Title\n\nbody', ' ', '', 'a'.repeat(90), '[share:x y]', 'line\nbreak\t tab', '`code` _x_ ~y~']
const text = () => r.pick(words) + r.pick(['', ' ', ' ' + r.pick(words)])
/** Message numbers that exist, roughly. */
let stored = 0
const id = () => 1 + r.below(Math.max(4, stored + 2))
let conversations = 0
const token = () => r.pick<() => any>([() => ({ reply: 'm' + r.below(12) }), () => ({ reply: 'm' + r.below(12), thread: true }), () => ({ to: 'd' + (1 + r.below(Math.max(3, conversations + 1))) }), () => ({ to: 'd1' }), () => ({ to: r.pick(['home', 'x', 'd', 5]) }), () => ({}), () => ({ to: 'd1', reply: 'm1' }), () => ({ reply: r.pick(['1', 'm', 'mx']) })])()
const files = () => r.pick([undefined, undefined, [], ['note.txt'], ['sub/pic.png', 'note.txt'], ['fake.png', 'data'], ['missing'], ['../outside.txt'], ['escape.txt'], ['sub'], ['big.bin'], Array(11).fill('note.txt'), 'note.txt', [''], ['./sub/../note.txt']])
const images = () => r.pick([undefined, undefined, undefined, [], ['IMAGE'], ['IMAGE', 'WIDE'], ['0123456789abcdef.png'], ['../../etc/passwd']])
const inbound = () => ({
  author: { name: 'Ann', id: '7', ...maybe(0.3, () => ({ bot: r.next() < 0.5 })) },
  where: '#general',
  place: { channel: 'c' + r.below(3), ...maybe(0.7, () => ({ thread: r.pick([null, 't1']) })), dm: r.next() < 0.3 },
  message: String(800 + r.below(20)),
  text: text(),
  ...maybe(0.4, () => ({ inline: r.next() < 0.5 })),
  ...maybe(0.3, () => ({ attachments: [{ name: 'f', url: 'http://f', content_type: 'text/plain', size: 5 }] })),
  ...maybe(0.3, () => ({ missed: [{ author: { name: 'B', id: '8' }, message: '799', text: 'before', date: 'd' }] })),
  ...maybe(0.2, () => ({ quote: { author: { name: 'B', id: '8' }, message: '1', text: 'q' } })),
})
const lookupArgs = () => ({ to: r.pick([undefined, 'd1', 'd' + (1 + r.below(5)), 'https://chatty.test/c/1', 'https://other.test/1', 'zzz']), messenger: r.pick([undefined, undefined, 'web', 'chatty', 'nobody']), message: r.pick([undefined, '1', String(id()), 'x']), link: r.pick([undefined, undefined, 'https://chatty.test/m/1', 'nope']), query: r.pick([undefined, '', 'hello', 'DEPLOY', 'web', 'own', 'zz']), before: r.pick([undefined, String(id()), 'x']), server: r.pick([undefined, undefined, 'S']), channel: r.pick([undefined, undefined, true, false]), limit: r.pick([undefined, 1, 5, 50, 51, 0]) })
for (const b of browsers) add('sql', `insert into push_subscriptions values('${push}/${b.name}','${b64(b.p256dh)}','${b64(b.auth)}',1)`)
add('image', { hex: Buffer.from(png).toString('hex') })
add('image', { hex: Buffer.from(wide).toString('hex') })
add('image', { hex: '00112233' })
for (let i = 0; i < Number(args.count ?? 160); i++) {
  at += r.pick([0, 1, 30, 100])
  add('clock', at)
  r.pick<() => void>([
    () => (stored++, add('say', { text: text(), images: images(), quoteId: maybe(0.3, id), threadId: maybe(0.4, id) })),
    () => (stored++, add('say', { text: r.pick(words) })),
    () => (conversations++, add('receive', inbound())),
    () => (conversations++, add('receive', inbound())),
    () => (stored++, add('send', { ...token(), text: r.pick([text(), text(), 'explode', 'x'.repeat(301)]), files: files(), mention: r.pick([undefined, ['7'], 'x', []]), ...maybe(0.1, () => ({ ui: {} })) })),
    () => (stored++, add('send', { ...token(), text: r.pick(words) })),
    () => (stored++, add('send', { ...token(), text: r.pick(words) })),
    () => (stored++, add('notify', { title: r.pick(['News', ' ', 'T'.repeat(121), undefined, '*Big*']), text: r.pick([undefined, text(), 'y'.repeat(300)]), files: files(), mention: r.pick([undefined, ['7'], 5]) })),
    () => add('endTurn'),
    () => add('typing', 1 + r.below(4)),
    () => add('lookup', r.pick(['message', 'history', 'search', 'participants', 'channels']), lookupArgs()),
    () => add('lookup', r.pick(['message', 'history', 'search', 'participants', 'channels']), lookupArgs()),
    () => (stored++, add('secretForm', r.pick(['TOKEN', 'bad name']), 'Your token', maybe(0.3, id) ?? null)),
    () => add('history', r.pick([null, id()]), r.pick([null, 1, 5, 500, 0])),
    () => add('thread', id(), r.pick([null, id()]), r.pick([null, 2])),
    () => add('markRead', r.pick([null, id()]), id(), r.next() < 0.5),
    () => add('unread'),
    () => add('inbox', r.pick([null, null, id()]), r.pick([null, 2]), r.pick(['open', 'done', 'all']), r.pick(['', '', ' ', 'News', 'hello'])),
    () => add('item', id()),
    () => add('mark', id(), r.pick(['seen', 'done', 'open'])),
    () => add('finish'),
    () => add('presence', r.pick(['a', 'b']), r.pick(['connect', 'active', 'idle', 'gone'])),
    () => add('pushStatus'),
    () => add('pushTest'),
  ])()
  add('chores')
  add('frames')
  /** Memory numbers the inputs that replies then refer to. */
  if (r.next() < 0.6) add('admit')
}
add('unread')
add('inbox', null, null, 'all', '')

const setup = ["insert into providers values('p','openai-completions','http://x',null)", "insert into models(provider,id) values('p','m')", "insert into model_images values('p','m')", "insert or ignore into bot_models(bot_id,default_provider,default_model) values('default','p','m')", `update bot_models set default_provider='p',default_model='m'${r.next() < 0.8 ? ",utility_provider='p',utility_model='m'" : ''}`]
const dirs = { ts: join(work, 'ts'), blood: join(work, 'blood') }
prepare(dirs.ts)
const layer = Layer.mergeAll(sqliteLayer(dirs.ts), FetchHttpClient.layer, BunServices.layer, BunCrypto.layer, Logger.layer([]), Layer.succeed(Language, fakeAnswer), Layer.succeed(Settings, { dataDir: dirs.ts, workspace: join(dirs.ts, 'workspace'), skillsDir: dirs.ts, publicUrl: 'https://blob.test', extensionUrl: '' }), Layer.effect(Changes, PubSub.sliding<string>(16)), ConfigProvider.layer(ConfigProvider.fromUnknown({})))
const real = Effect.runSync(Clock.Clock)
const clock = Object.assign(Object.create(real), { currentTimeMillis: Effect.sync(() => at * 1000), currentTimeMillisUnsafe: () => at * 1000 })
at = 1.79e9
let frames: any[] = []
const place = { channel: 'c1', thread: null, dm: false }
const message = { author: { name: 'Ann', id: '7' }, message: '900', text: 'found', date: '2026-01-01' }
const transport = (frame: any) =>
  Effect.suspend((): Effect.Effect<any, any> => {
    frames.push(frame)
    if (frame.text === 'explode') return Effect.fail(problem('Chatty is down'))
    switch (frame.type) {
      case 'messenger.message': return Effect.succeed(message)
      case 'messenger.history':
      case 'messenger.search': return Effect.succeed([message])
      case 'messenger.participants': return Effect.succeed([{ name: 'Ann', id: '7', extra: 1 }])
      case 'messenger.channels': return Effect.succeed([{ id: 'c1', name: 'general', server: 'S', guild_id: 'g', thread: false, url: 'u', place }, { id: 'c2', name: 'plain', server: 'S', guild_id: 'g', thread: true, url: 'u' }])
    }
    return Effect.succeed(null)
  })
/** `admit` stores what waits in the inbox as memory messages, the way the chat does. */
const admitSql = (inputs: any[], first: number) => inputs.map((i, n) => [first + n, i.kind, i.text, JSON.stringify(i.meta)])
const names: Record<string, string> = {}
const fill = (a: any) => JSON.parse(JSON.stringify(a).replaceAll('"IMAGE"', JSON.stringify(names.png)).replaceAll('"WIDE"', JSON.stringify(names.wide)))
const inputs: Record<'ts' | 'blood', any[]> = { ts: [], blood: [] }
const ts = (await Effect.runPromise(
  Effect.gen(function* () {
    yield* (yield* Vault).unlock('app key', undefined, true)
    const notifyHome = (id: number, body: string, mention: readonly string[], sent: readonly any[]) => Effect.sync(() => void frames.push({ home: id, text: body, mention, files: sent }))
    const registry = yield* makeRegistry(notifyHome)
    yield* registry.handle('chatty', transport, { type: 'messenger.register', origins: ['https://chatty.test'] })
    const presence = yield* Presence
    const nil = Effect.as(null)
    const db = new Database(join(dirs.ts, 'agent.db'))
    for (const s of setup) db.exec(s)
    const run: Record<string, (...a: any[]) => Effect.Effect<any, any, any>> = {
      sql: s => Effect.sync(() => void db.exec(s)),
      clock: s => Effect.sync(() => void (at = s)),
      image: ({ hex }) =>
        Effect.promise(async () => {
          /** Uploading is an HTTP route in TypeScript, so its steps are repeated here. */
          const bytes = Buffer.from(hex, 'hex')
          const m = await new Bun.Image(bytes).metadata()
          const name = new Bun.CryptoHasher('sha256').update(bytes).digest('hex').slice(0, 16) + '.' + m.format
          mkdirSync(join(dirs.ts, 'docs/images'), { recursive: true, mode: 0o700 })
          writeFileSync(join(dirs.ts, 'docs/images', name), bytes, { mode: 0o600 })
          if (m.width > 1568) writeFileSync(join(dirs.ts, 'docs/images', name + '.jpg'), await new Bun.Image(bytes).resize(1568, Math.round((m.height * 1568) / m.width)).jpeg({ quality: 85 }).bytes(), { mode: 0o600 })
          names[m.format === 'png' ? 'png' : 'wide'] = name
          return name
        }),
      say: p => receiveWebMessage(registry.inbox, p).pipe(nil),
      receive: p => registry.handle('chatty', transport, { type: 'messenger.receive', ...p }).pipe(Effect.map((x: any) => Number(x.to.slice(1)))),
      send: registry.send,
      notify: registry.notify,
      typing: registry.typing,
      endTurn: () => registry.endTurn.pipe(nil),
      lookup: (method, p) => registry.lookup(method, p).pipe(Effect.map(s => JSON.parse(s))),
      secretForm: (name, label, thread) => web.secretForm(name, label, thread),
      history: (before, limit) => web.webHistory(before ?? undefined, limit ?? undefined),
      thread: (id, before, limit) => web.webThread(id, before ?? undefined, limit ?? undefined),
      markRead: (thread, upTo, dismiss) => web.markChatRead(thread, upTo, dismiss).pipe(nil),
      unread: () => web.webUnreadSummary(),
      inbox: (before, limit, status, query) => web.webInbox(before ?? undefined, limit ?? undefined, status, query || undefined),
      item: id => web.webInboxItem(id).pipe(Effect.map(x => x.item)),
      mark: (id, how) => ({ seen: web.markInboxSeen, done: web.markInboxRead, open: web.reopenInboxItem })[how as 'seen'](id).pipe(nil),
      finish: () => web.markAllInboxRead().pipe(nil),
      presence: (id, how) => (how === 'connect' ? presence.connect(id) : how === 'gone' ? presence.disconnect(id) : presence.report(id, how)),
      pushStatus: () => webPushStatus().pipe(Effect.map(({ publicKey, ...x }) => ({ ...x, publicKey: publicKey.length }))),
      pushTest: () => testWebPush().pipe(Effect.map(x => x.sent)),
      chores: () => Effect.promise(async () => void (await Bun.sleep(Number(args.pause ?? 12)))),
      frames: () => Effect.sync(() => frames.splice(0)),
      admit: () =>
        Effect.gen(function* () {
          const got: any[] = []
          while (yield* Queue.size(registry.inbox)) got.push(yield* Queue.take(registry.inbox))
          for (const row of admitSql(got, inputs.ts.length)) db.query("insert into memory_messages values(?,?,?,1,'2026-01-01T00:00:00Z',0,?)").run(...(row as any[]))
          inputs.ts.push(...got)
          return got
        }),
    }
    return yield* Effect.forEach(list, ({ fn, args }) =>
      Effect.suspend(() => run[fn]!(...fill(args))).pipe(
        Effect.map(ok => ({ ok: ok ?? null })),
        Effect.catchCause((c: any) => Effect.succeed({ error: String(c.reasons?.[0]?.error?.message ?? c.reasons?.[0]?.defect ?? c) })),
        Effect.provideService(Clock.Clock, clock as any),
      ),
    )
  }).pipe(Effect.provide(Layer.mergeAll(Vault.layer, PresenceLive).pipe(Layer.provideMerge(layer))), Effect.scoped) as Effect.Effect<any[]>,
)) as any[]
{
  /** Push identities are random, so the numbers of rows and lengths are compared, not the keys. */
}
side = 'blood'
at = 1.79e9
const { spawnTool } = await import('./sides.ts')
prepare(dirs.blood)
void cpSync, runBlood
const tool = spawnTool(dirs.blood, 'messages')
await tool.call('vault.unlock', 'app key', null, true)
for (const s of setup) await tool.call('auto.sql', s)
const blood: any[] = []
for (const { fn, args } of list) {
  if (fn === 'clock') {
    at = args[0]
    blood.push(await tool.call('auto.clock', at))
  } else if (fn === 'sql') blood.push(await tool.call('auto.sql', args[0]))
  else if (fn === 'admit') {
    const got: any = await tool.call('msg.inputs')
    for (const [i, kind, body, meta] of admitSql(got.ok, inputs.blood.length))
      await tool.call('memory.insertMessage', i, kind, body, 1, '2026-01-01T00:00:00Z', meta, 0)
    inputs.blood.push(...got.ok)
    blood.push(got)
  } else {
    const reply: any = await tool.call('msg.' + fn, ...fill(args))
    if (fn === 'pushStatus' && reply.ok) reply.ok.publicKey = reply.ok.publicKey.length
    blood.push(reply)
  }
}
await tool.close()
service.stop(true)

/** Absent and null fields mean the same in stored details. */
const tidy = (v: any): any => (Array.isArray(v) ? v.map(tidy) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && !(Array.isArray(x) && !x.length)).map(([k, x]) => [k, tidy(x)])) : v)
const own = /^(Supply|Expected (reply|to|a web)|Reply token|Unknown conv|Messenger unavail|Use (notify|reply)|Text exceeds|Title exceeds|Configure|Enable|Image unavail|Quoted|Thread|Missing (?!key)|UI is|Share|Cannot attach|File |At most|Attachment|Web chat|Chatty|Parent|Specify (?!a message)|Invalid secret)/
const plain = (fn: string, v: any) => ('error' in v ? (own.test(v.error) ? 'error ' + v.error : 'error') : dropHalfEmoji(show(['admit', 'frames', 'lookup'].includes(fn) ? tidy(v.ok) : v.ok)))
const failures: string[] = []
const differ = (what: string, x: string, y: string, note = '') => {
  const [a, b] = [x, y].map(s => s.replace(/req_[0-9a-f]{48}/g, 'req')) as [string, string]
  if (a === b) return
  let from = 0
  while (a[from] === b[from]) from++
  from = Math.max(0, from - 90)
  failures.push(`${what}\n    ts    ${a.slice(from, from + 260)}\n    blood ${b.slice(from, from + 260)} ${note}`)
}
list.forEach((c, i) => differ(`#${i} ${c.fn}(${JSON.stringify(c.args).slice(0, 170)})`, plain(c.fn, ts[i]), plain(c.fn, blood[i]), `| ${ts[i].error ?? ''} | ${blood[i].error ?? ''}`))
/** TypeScript sends to four browsers at once, so their order varies, and it may write twice to one that just left. */
const sent = (lines: string[]) => lines.filter(l => !l.includes('"to":"gone"')).toSorted().join('\n')
differ('pushes', sent(pushes.ts), sent(pushes.blood))
const [left, right] = [dump(join(dirs.ts, 'agent.db')), dump(join(dirs.blood, 'agent.db'))]
const steady = (table: string, lines?: string[]) =>
  (lines ?? [])
    .map(l => JSON.parse(l))
    .map(o => (table === 'push_vapid' ? { public: o.public_key.length } : table === 'secret_requests' ? { ...o, token_hash: 0 } : table === 'web_surfaces' ? { ...o, descriptor: o.descriptor.replace(/req_\w+/, 'req') } : table === 'memory_messages' ? { ...o, meta: tidy(JSON.parse(o.meta)) } : o))
    .map(show)
    .sort()
for (const [table, lines] of left.out) if (!/^(app_key|web_sessions)$/.test(table)) differ('table ' + table, dropHalfEmoji(show(steady(table, lines))), show(steady(table, right.out.get(table))))
const docs = (dir: string) => readdirSync(join(dir, 'docs'), { recursive: true }).map(String).sort().map(f => (f.endsWith('.jpg') ? f : f + ' ' + (f.includes('.') ? Bun.hash(readFileSync(join(dir, 'docs', f))) : ''))).join('\n')
differ('saved files', docs(dirs.ts), docs(dirs.blood))
const failed = ts.filter(x => 'error' in x).length
console.log(`messenger ${seed}: ${list.length} calls, ${failed} expected errors, ${inputs.ts.length} inputs, ${pushes.ts.length} pushes, ${left.out.get('web_messages')!.length} messages, ${failures.length} differences`)
for (const f of failures.slice(0, Number(args.show ?? 6))) console.log('  ' + f)
if (!failures.length) rmSync(work, { recursive: true, force: true })
process.exit(failures.length ? 1 : 0)
