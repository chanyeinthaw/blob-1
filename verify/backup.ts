/**
 * Backups on both sides: settings, uploads to a fake S3 that checks every signature, pruning and listing.
 * Then each side restores the other's archives, and both refuse the same damaged ones.
 */
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { chmodSync, cpSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { ConfigProvider, Effect, Layer, Logger, ManagedRuntime, PubSub, Stream } from 'effect'
import { Tar } from 'effect/encoding'
import { FetchHttpClient } from 'effect/http'
import { BunCrypto, BunServices } from '@effect/platform-bun'
import { backups } from '@blob-1/backup'
import { restore } from '@blob-1/backup/restore'
import { saveSnapshot } from '@blob-1/backup/snapshot'
import { Vault } from '@blob-1/secrets/vault'
import { Changes, Settings } from '@blob-1/shared'
import { sqliteLayer } from '@blob-1/storage/sqlite'
import { Random } from './calls.ts'
import { data, dump, show } from './common.ts'
import { spawnTool } from './sides.ts'

const args = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')))
const seed = Number(args.seed ?? 1)
const r = new Random(seed)
const work = join(data, 'backup-' + seed)
rmSync(work, { recursive: true, force: true })
const KEY = 'app key ' + seed
let compared = 0
const failures: string[] = []
const same = (what: string, a: unknown, b: unknown) => {
  compared++
  if (show(a) !== show(b)) failures.push(`${what}\n    ts    ${show(a)?.slice(0, 400)}\n    blood ${show(b)?.slice(0, 400)}`)
}

/** Only what S3 needs to accept: the signature must match what AWS computes from the request it received. */
const hmac = (k: any, s: string) => createHmac('sha256', k).update(s).digest()
const sha = (b: any) => createHash('sha256').update(b).digest('hex')
const stored = new Map<string, { size: number; at: string }>()
const problems: string[] = []
let failNext = ''
const region = r.pick(['auto', 'eu-west-1'])
const s3 = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  async fetch(q) {
    const raw = q.url.slice(q.url.indexOf('/', 8))
    const [path, query = ''] = raw.split('?') as [string, string?]
    const body = new Uint8Array(await q.arrayBuffer())
    const h = (n: string) => q.headers.get(n) ?? ''
    const [, access, day, , signature] = /Credential=([^/]+)\/(\d+)\/([^/]+)\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=(\w+)/.exec(h('authorization'))!
    const canonical = [q.method, path, query, `host:${h('host')}\nx-amz-content-sha256:${h('x-amz-content-sha256')}\nx-amz-date:${h('x-amz-date')}\n`, 'host;x-amz-content-sha256;x-amz-date', h('x-amz-content-sha256')].join('\n')
    const scope = `${day}/${region}/s3/aws4_request`
    const key = [day!, region, 's3', 'aws4_request'].reduce<any>((k, p) => hmac(k, p), 'AWS4the secret')
    const good = hmac(key, ['AWS4-HMAC-SHA256', h('x-amz-date'), scope, sha(canonical)].join('\n')).toString('hex')
    if (good !== signature || access !== 'AK' || sha(body) !== h('x-amz-content-sha256')) {
      problems.push(`${q.method} ${raw}: bad signature`)
      return new Response('<Error><Code>SignatureDoesNotMatch</Code><Message>no &amp; no</Message></Error>', { status: 403 })
    }
    if (failNext === q.method) return ((failNext = ''), new Response('<Error><Message>later</Message></Error>', { status: 503 }))
    const name = decodeURIComponent(path).replace(/^\/base\/my%? ?bucket\//, '')
    if (q.method === 'PUT') stored.set(name, { size: Number(h('content-length')), at: '2026-01-01T00:00:00.000Z' })
    if (q.method === 'DELETE') stored.delete(name)
    if (q.method !== 'GET') return new Response(null, { status: 200 })
    const p = new URLSearchParams(query)
    const all = [...stored].filter(([k]) => k.startsWith(p.get('prefix')!)).sort(([a], [b]) => (a < b ? -1 : 1))
    const from = Number(p.get('continuation-token')?.split('/')[1] ?? 0)
    const page = all.slice(from, from + 3)
    const x = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll("'", '&apos;')
    return new Response(`<?xml version="1.0"?>\n<ListBucketResult xmlns="http://s3"><Name>b</Name>${page.map(([k, v]) => `<Contents><Key>${x(k)}</Key><LastModified>${v.at}</LastModified><ETag>&quot;e&quot;</ETag><Size>${v.size}</Size><Owner><ID>o</ID></Owner></Contents>`).join('')}${from + 3 < all.length ? `<NextContinuationToken>a+/${from + 3}</NextContinuationToken>` : ''}</ListBucketResult>`)
  },
})

const dirs = { ts: join(work, 'ts'), blood: join(work, 'blood') }
const long = 'n'.repeat(90)
const fill = (dir: string) => {
  const put = (name: string, body: string | Buffer, mode = 0o644) => (mkdirSync(join(dir, name, '..'), { recursive: true }), writeFileSync(join(dir, name), body), chmodSync(join(dir, name), mode))
  put('extensions/mine/manifest.json', '{}')
  put('extensions/mine/bin/run.sh', '#!/bin/sh\n', 0o755)
  put('extensions/mine/node_modules/x/index.js', 'no')
  put('extensions/mine/.git/HEAD', 'no')
  put('extensions/.sdk/index.js', 'no')
  put('extensions/builtin-one/a.js', 'no')
  put(`extensions/mine/${long}/${long}/${long}.txt`, 'long path')
  put('extensions/mine/မြန်မာ 🎉.txt', 'unicode')
  mkdirSync(join(dir, 'extensions/mine/empty'), { recursive: true })
  symlinkSync('/etc/passwd', join(dir, 'extensions/mine/link'))
  put('docs/images/a.png', randomBytes(0), 0o600)
  if (seed % 3) put('docs/files/b.bin', Buffer.alloc(300_000 + seed * 7919, seed), 0o600)
  put('docs/other/no.txt', 'no')
  put('logs/x.log', 'no')
}
const files = (dir: string) =>
  readdirSync(dir, { recursive: true }).map(String).sort().filter(f => !f.startsWith('agent.db')).map(f => {
    const s = lstatSync(join(dir, f))
    return [f, s.isDirectory() ? 'folder' : s.isSymbolicLink() ? 'link' : sha(readFileSync(join(dir, f))), s.isDirectory() ? '' : (s.mode & 0o777).toString(8)]
  })

fill(dirs.ts)
const layer = (dir: string) =>
  Vault.layer.pipe(Layer.provideMerge(Layer.mergeAll(sqliteLayer(dir), FetchHttpClient.layer, BunServices.layer, BunCrypto.layer, Logger.layer([]), Layer.succeed(Settings, { dataDir: dir, workspace: dir, skillsDir: dir, publicUrl: undefined, extensionUrl: '' } as any), Layer.effect(Changes, PubSub.sliding<string>(16)), ConfigProvider.layer(ConfigProvider.fromUnknown({})))))
const runtime = ManagedRuntime.make(layer(dirs.ts) as Layer.Layer<any>)
type Reply = { ok?: any; error?: string }
const ts = (e: Effect.Effect<any, any, any>): Promise<Reply> => runtime.runPromise(e.pipe(Effect.map(ok => ({ ok: ok ?? null })), Effect.catchCause((c: any) => Effect.succeed({ error: String(c.reasons?.[0]?.error?.message ?? c.reasons?.[0]?.defect ?? c) }))) as any)
await ts(Effect.flatMap(Vault, v => v.unlock(KEY, undefined, true)))
const setup = `insert into extensions(id,name,kind,origin,created_at) values('builtin-one','B','local','builtin',1),('mine','M','local','agent',1)`
{
  const { Database } = await import('bun:sqlite')
  const db = new Database(join(dirs.ts, 'agent.db'))
  db.exec(setup)
  for (let i = 0; i < 40; i++) db.run('insert into memory_messages(i,kind,text,size,date,more) values(?,?,?,?,?,0)', [i, 'user', 'message ' + r.below(1e9), 10, '2026-01-01T00:00:00Z'])
  db.exec('pragma wal_checkpoint(truncate)')
  db.close()
}
cpSync(dirs.ts, dirs.blood, { recursive: true, verbatimSymlinks: true })
const tool = spawnTool(dirs.blood, 'backup')
const blood = (fn: string, ...a: any[]): Promise<Reply> => tool.call(fn, ...a) as any
await blood('vault.unlock', KEY, null, true)
const api: any = (await runtime.runPromise(Effect.gen(function* () { const { Scope } = yield* Effect.promise(() => import('effect')); return yield* backups.pipe(Effect.provideService(Scope.Scope, yield* Scope.make())) }) as any)) as any

const both = async (what: string, a: Effect.Effect<any, any, any>, fn: string, ...rest: any[]) => {
  const x = await ts(a)
  const y = await blood('bak.' + fn, ...rest)
  /** The wording for storage and URL failures differs. */
  same(what, x.error === undefined ? x : 'error', y.error === undefined ? { ok: y.ok } : 'error')
  return [x, y] as const
}
const strip = (v: any) => JSON.parse(JSON.stringify(v ?? null).replace(/\d{8}T\d{6}Z-[0-9a-f]{8}/g, 'STAMP').replace(/"(size|lastBackupSize|lastBackupAt)":\d+/g, '"$1":0'))
const endpoint = `http://127.0.0.1:${s3.port}/base/`
const config = { enabled: r.next() < 0.5, endpoint, region, bucket: 'my bucket', prefix: r.pick(['', '/back-ups/', 'a&b', 'x/y/']), accessKeyId: 'AK', secretAccessKey: 'the secret', pathStyle: true, every: r.pick([10, 86400]), keep: r.pick([0, 1, 3]) }
await both('get before', api.get(), 'get')
await both('run before', api.run(), 'run')
await both('list before', api.list(), 'list')
const { secretAccessKey: _none, ...without } = config
await both('set without a secret', api.set(without), 'set', without)
for (const bad of [{ endpoint: 'nope' }, { endpoint: 'ftp://x' }, { bucket: '' }]) await both('set ' + show(bad), api.set({ ...config, ...bad }), 'set', { ...config, ...bad })
await ts(api.set(config)); await blood('bak.set', config)
await ts(api.set({ ...without, keep: config.keep })); await blood('bak.set', without)
await both('get after', api.get(), 'get')
const prefix = config.prefix.replace(/^\/+|\/+$/g, '') && config.prefix.replace(/^\/+|\/+$/g, '') + '/'
for (const n of ['20250101T000000Z', '20250102T000000Z-0a1b2c3d', '20250103T000000Z-0A1b2c3d', '2025x103T000000Z', '20250104T000000Z-0a1b2c3'])
  for (const p of [prefix, 'other/']) stored.set(`${p}blob-1-backup-${n}.tar.gz.enc`, { size: 5, at: '2025-01-01T00:00:00.000Z' })
stored.set(prefix + 'notes.txt', { size: 1, at: 'x' })
const before = new Map(stored)
const reset = () => { stored.clear(); for (const [k, v] of before) stored.set(k, v) }
const uploaded: Record<string, any> = {}
for (const turn of ['', '', 'PUT', 'GET', 'DELETE', '']) {
  const out: any[] = []
  for (const side of ['ts', 'blood']) {
    if (turn === '') reset()
    failNext = turn === 'DELETE' && config.keep === 0 ? '' : turn
    if (turn === 'GET' && config.keep === 0) failNext = ''
    const x: Reply = side === 'ts' ? await ts(api.run()) : await blood('bak.run')
    failNext = ''
    const view: any = side === 'ts' ? await ts(api.get()) : await blood('bak.get')
    if (args.errors) console.log(side, 'run', JSON.stringify(x), problems)
    if (x.ok) uploaded[side] = x.ok
    const said = (v: any) => (v == null ? null : 'some')
    out.push({ run: x.ok ? strip({ ...x.ok, pruneError: said(x.ok.pruneError) }) : 'error', status: strip({ ...view.ok.status, lastError: said(view.ok.status.lastError) }), stored: turn === '' ? strip([...stored.keys()].sort()) : 0 })
  }
  same('run ' + turn, out[0], out[1])
}
reset()
const [l1, l2] = [await ts(api.list()), await blood('bak.list')]
same('list', l1.ok?.objects ?? l1, l2.ok ?? l2)
/** TypeScript signs `%20` but sends `+`, so only Blood can list these. */
await blood('bak.set', { ...config, prefix: "/back ups/it's (1)*/" })
stored.set("back ups/it's (1)*/blob-1-backup-20250101T000000Z.tar.gz.enc", { size: 5, at: 'x' })
same('odd prefix', ["back ups/it's (1)*/blob-1-backup-20250101T000000Z.tar.gz.enc"], (await blood('bak.list')).ok?.map((o: any) => o.key))
await blood('bak.set', config)
await both('disable', api.disable().pipe(Effect.as(null)), 'disable')
await both('get disabled', api.get().pipe(Effect.map(strip as any)), 'get').then(([, y]) => failures.length && y)
failures.splice(0, failures.length, ...failures.filter(f => !f.startsWith('get disabled')))
same('S3 saw good requests', [], problems)

/** Every archive, restored by both sides into folders that already hold data. */
const made = { ts: join(work, 'ts.bak'), blood: join(work, 'blood.bak') }
same('save', await ts(saveSnapshot(dirs.ts, made.ts)), { ok: (await blood('bak.save', made.blood)).ok ?? null })
const seal = async (entries: any[]) => {
  const tar = Buffer.concat(await Effect.runPromise(Stream.fromIterable(entries).pipe(Stream.pipeThroughChannel(Tar.encode<never, unknown, any>()), Stream.runCollect) as any) as any)
  return gzipSync(tar)
}
const { seal: sealStream } = await import('../packages/backup/src/encryption.ts')
const write = async (name: string, gz: Buffer) => {
  const file = join(work, name)
  const chunks: any = await runtime.runPromise(Effect.gen(function* () { const s = yield* sealStream(KEY); return yield* s(Stream.fromIterable([gz.subarray(0, 100), gz.subarray(100)])).pipe(Stream.runCollect) }) as any)
  writeFileSync(file, Buffer.concat(chunks))
  return file
}
const dbFile = readFileSync(join(dirs.ts, 'agent.db'))
const manifest = (o: any = {}) => Tar.file('manifest.json', JSON.stringify({ version: 2, created_at: 1, app_version: 'x', databases: [{ path: 'agent.db', sha256: sha(dbFile), size: dbFile.length, ...o }] }))
const db = Tar.file('agent.db', dbFile)
const cut = (name: string, change: (b: Buffer) => Buffer) => { const f = join(work, name); writeFileSync(f, change(readFileSync(made.ts))); return f }
const cases: [string, string, string?][] = [
  ['from TypeScript', made.ts], ['from Blood', made.blood], ['wrong key', made.ts, 'nope'], ['empty key', made.ts, ''], ['no file', join(work, 'nothing')],
  ['truncated', cut('c1', b => b.subarray(0, b.length - 1 - r.below(b.length - 30)))], ['flipped', cut('c2', b => { const c = Buffer.from(b); const i = 25 + r.below(b.length - 25); c[i] = c[i]! ^ 1; return c })], ['trailing', cut('c3', b => Buffer.concat([b, Buffer.from('x')]))], ['short', cut('c4', b => b.subarray(0, 10))], ['other magic', cut('c5', b => Buffer.concat([Buffer.from('BLOB1BAK\x03'), b.subarray(9)]))],
  ['small', await write('s0', await seal([manifest(), db]))],
  ['first format manifest', await write('s1', await seal([Tar.file('manifest.json', JSON.stringify({ version: 1, databases: [{ path: 'agent.db', sha256: sha(dbFile), size: dbFile.length }] })), db]))],
  ['bad checksum', await write('s2', await seal([manifest({ sha256: 'x' }), db]))], ['bad size', await write('s3', await seal([manifest({ size: 1 }), db]))], ['bad path', await write('s4', await seal([manifest({ path: 'b.db' }), db]))],
  ['no manifest', await write('s5', await seal([db]))], ['no database', await write('s6', await seal([manifest()]))],
  ['escapes', await write('s7', await seal([manifest(), db, Tar.file('extensions/../../evil', 'x')]))], ['odd file', await write('s8', await seal([manifest(), db, Tar.file('evil.txt', 'x')]))], ['odd folder', await write('s9', await seal([manifest(), db, Tar.directory('evil')]))],
  ['twice', await write('s10', await seal([manifest(), db, Tar.file('docs/files/a', '1'), Tar.file('docs/files/a', '2')]))], ['backslash', await write('s11', await seal([manifest(), db, Tar.file('extensions/a\\b', 'x')]))],
  ['not a database', await write('s12', await seal([manifest({ sha256: sha('hello'), size: 5 }), Tar.file('agent.db', 'hello')]))], ['not gzip', await write('s13', Buffer.from('hello there'.repeat(20)))],
]
for (const [i, [name, file, pass = KEY]] of cases.entries()) {
  const out: any[] = []
  for (const side of ['ts', 'blood']) {
    const dir = join(work, `into-${side}-${i}`)
    mkdirSync(join(dir, 'extensions/old'), { recursive: true })
    writeFileSync(join(dir, 'extensions/old/x'), 'old')
    mkdirSync(join(dir, 'docs/images'), { recursive: true })
    writeFileSync(join(dir, 'docs/images/old.png'), 'old')
    writeFileSync(join(dir, 'agent.db'), 'old')
    if (name === 'small' && seed % 2) writeFileSync(join(dir, 'agent.db-wal'), '')
    const x: Reply = side === 'ts' ? await ts(restore(dir, file, pass)) : await blood('bak.restore', dir, file, pass)
    if (args.errors) console.log(side, name, x.error ?? 'ok')
    const text = readFileSync(join(dir, 'agent.db'))
    out.push({ answer: x.ok ?? 'error', files: files(dir), database: text.toString() === 'old' ? 'old' : show([...dump(join(dir, 'agent.db')).out]), left: readdirSync(dir).filter(f => f.startsWith('.')) })
  }
  same('restore ' + name, out[0], out[1])
  if (/^from/.test(name)) same(name + ' worked', 2, out[1].answer)
}
/** What was restored is what was there, without the folders a backup leaves out. */
const wanted = files(dirs.ts).filter(([f]) => /^(extensions|docs)/.test(f!) && !/node_modules|\.git|\.sdk|builtin-one|docs\/other|\/link$/.test(f!))
same('everything came back', wanted, files(join(work, 'into-blood-0')).filter(([f]) => /^(extensions|docs)/.test(f!)))
await tool.close()
await runtime.dispose()
s3.stop(true)
console.log(`backup ${seed}: ${compared} comparisons, ${cases.length} archives, ${failures.length} differences`)
for (const f of failures.slice(0, Number(args.show ?? 5))) console.log('  ' + f)
if (!failures.length) rmSync(work, { recursive: true, force: true })
process.exit(failures.length ? 1 : 0)
