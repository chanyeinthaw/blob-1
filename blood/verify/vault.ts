/** Lets both servers share one database and checks each opens, signs in to and re-keys what the other wrote. */
import { Database } from 'bun:sqlite'
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { ConfigProvider, Effect, Layer, ManagedRuntime, PubSub } from 'effect'
import { BunCrypto, BunServices } from '@effect/platform-bun'
import { Changes, Settings } from '@blob-1/shared'
import { expandShares, secret, secretOperations, share } from '@blob-1/secrets'
import { Vault } from '@blob-1/secrets/vault'
import { sqliteLayer } from '@blob-1/storage/sqlite'
import { blood, data, show } from './common.ts'

type Reply = { ok: any } | { error: string; status: number }
interface Side {
  name: string
  call: (fn: string, ...args: any[]) => Promise<Reply>
  close: () => Promise<unknown>
}

const typescript = (dir: string): Side => {
  const settings = { dataDir: dir, workspace: dir, skillsDir: dir, publicUrl: 'https://blob.test', extensionUrl: '' }
  const base = Layer.mergeAll(
    sqliteLayer(dir),
    BunServices.layer,
    BunCrypto.layer,
    Layer.succeed(Settings, settings),
    Layer.effect(Changes, PubSub.sliding<string>(16)),
    ConfigProvider.layer(ConfigProvider.fromUnknown({})),
  )
  const runtime = ManagedRuntime.make(Vault.layer.pipe(Layer.provideMerge(base)) as Layer.Layer<any>)
  const run: Record<string, (...a: any[]) => Effect.Effect<any, any, any>> = {
    value: secret,
    share,
    expandShares,
    save: (name, value) => Effect.flatMap(secretOperations, o => o.secretsSet({ name, value })).pipe(Effect.as(null)),
    list: () => Effect.flatMap(secretOperations, o => o.secretsList()),
    requestLink: (name, label) => Effect.flatMap(secretOperations, o => o.secretsRequestLink({ name, label: label ?? undefined })),
    unlock: (pass, setup, initial) => Effect.flatMap(Vault, v => v.unlock(pass, setup ?? undefined, initial)).pipe(Effect.as(null)),
    rekey: (a, b) => Effect.flatMap(Vault, v => v.rekey(a, b)).pipe(Effect.map(r => r.reencryptedRows)),
    seal: v => Effect.flatMap(Vault, x => x.seal(v)),
    open: v => Effect.flatMap(Vault, x => x.open(v)),
    login: p => Effect.flatMap(Vault, x => x.login(p)),
    logout: s => Effect.flatMap(Vault, x => x.logout(s)).pipe(Effect.as(null)),
    state: s => Effect.flatMap(Vault, x => x.state(s)),
    changePassword: (a, b) => Effect.flatMap(Vault, x => x.changePassword(a, b)).pipe(Effect.as(null)),
  }
  return {
    name: 'ts',
    call: (fn, ...args) =>
      runtime.runPromise(
        run[fn]!(...args).pipe(
          Effect.map(ok => ({ ok })),
          Effect.catch((e: any) => Effect.succeed({ error: e._tag === 'Problem' ? e.message : String(e), status: e.status ?? 0 })),
        ) as Effect.Effect<Reply>,
      ),
    close: () => runtime.dispose(),
  }
}

const bloodSide = (dir: string): Side => {
  const p = Bun.spawn([blood, 'vault', join(dir, 'agent.db'), dir], { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' })
  const reader = p.stdout.getReader()
  const decoder = new TextDecoder()
  let text = ''
  return {
    name: 'blood',
    call: async (fn, ...args) => {
      p.stdin.write(JSON.stringify({ fn: 'vault.' + fn, args }) + '\n')
      await p.stdin.flush()
      while (!text.includes('\n')) {
        const { value, done } = await reader.read()
        if (done) throw new Error('Blood stopped during ' + fn)
        text += decoder.decode(value, { stream: true })
      }
      const line = text.slice(0, text.indexOf('\n'))
      text = text.slice(line.length + 1)
      return JSON.parse(line)
    },
    close: async () => {
      p.stdin.end()
      await p.exited
    },
  }
}

let passed = 0
const failures: string[] = []
const equal = (what: string, actual: unknown, expected: unknown) => {
  if (show(actual) === show(expected)) passed++
  else failures.push(`${what}\n    got      ${show(actual)?.slice(0, 300)}\n    expected ${show(expected)?.slice(0, 300)}`)
}

/** Every column the vault encrypts, with rows that hold plain text until the first unlock. */
const seedPlain = (file: string) => {
  const db = new Database(file)
  db.exec(`
    insert into providers(id,api,base_url,api_key) values('p','openai-completions','http://x','plain providers.api_key');
    insert into secrets values('old','plain secrets.value',1,1);
    insert into secret_shares(token_hash,id,token,name,label,value,expires_at,created_at) values(x'01','s1','plain secret_shares.token','n','l','plain secret_shares.value',9999999999,1);
    insert into mcp_servers(id,transport,command,args,env,url,headers,enabled) values('m','stdio','c','[]','plain mcp_servers.env',null,'plain mcp_servers.headers',1),('empty','stdio','c','[]','{}',null,'{}',1);
    insert into mcp_tokens values('m','plain mcp_tokens.credentials','plain mcp_tokens.registration');
    insert into mcp_oauth_states values('c','m','plain mcp_oauth_states.state',1);
    insert into webhooks(id,name,token,token_hash,created_at) values('h','n','plain webhooks.token',x'02',1);
    insert into backup_config(id,endpoint,region,bucket,access_key_id,secret_access_key) values(1,'e','r','b','a','plain backup_config.secret_access_key');
    insert into messenger_tokens values('d','plain messenger_tokens.token');
  `)
  db.close()
}

const every = (file: string) => {
  const db = new Database(file, { readonly: true })
  const found: Array<[string, string]> = []
  for (const { name } of db.query<{ name: string }, []>("select name from sqlite_schema where type='table'").all())
    for (const row of db.query<Record<string, unknown>, []>(`select * from "${name}"`).all())
      for (const [k, v] of Object.entries(row)) if (typeof v === 'string' && /^(enc:v1:|plain )/.test(v)) found.push([`${name}.${k}`, v])
  db.close()
  return found
}

const scenario = async (A: Side, B: Side, dir: string) => {
  const file = join(dir, 'agent.db')
  const tag = `${A.name}→${B.name}: `
  const eq = (what: string, actual: unknown, expected: unknown) => equal(tag + what, actual, expected)
  const both = async (what: string, fn: string, ...args: any[]) => {
    const [a, b] = [await A.call(fn, ...args), await B.call(fn, ...args)]
    eq(what, b, a)
    return a
  }
  await both('state before setup', 'state', '')
  await both('unlock before setup', 'unlock', 'key-1', null, false)
  await both('seal while locked', 'seal', 'x')
  await both('login while locked', 'login', 'x')
  await both('value while locked', 'value', 'old')
  seedPlain(file)
  eq('setup', await A.call('unlock', 'key-1', 'first password', true), { ok: null })
  eq('other side is locked', await B.call('state', ''), { ok: 'locked' })
  eq('wrong key', await B.call('unlock', 'nope', null, false), { error: 'Incorrect encryption key or corrupt data', status: 401 })
  eq('empty key', await B.call('unlock', '', null, false), await A.call('unlock', '', null, false))
  eq('unlock what the other set up', await B.call('unlock', 'key-1', null, false), { ok: null })
  await both('setup twice', 'unlock', 'key-1', 'again', true)

  const columns = [...new Set(every(file).map(([where]) => where))]
  eq('columns covered', columns.length, 12)
  const opens = async (when: string) => {
    for (const [where, value] of every(file)) {
      if (!where.startsWith('secrets.')) eq(`${when} ${where} is encrypted`, value.startsWith('enc:v1:'), true)
      const [a, b] = [await A.call('open', value), await B.call('open', value)]
      eq(`${when} ${where} opens`, b, a)
      if ('error' in a) eq(`${when} ${where} error`, a, 'no error')
      if (!where.startsWith('secret')) eq(`${when} ${where} text`, a, { ok: 'plain ' + where })
    }
  }
  await opens('after setup')

  const values = ['short', 'မင်္ဂလာပါ 🎉', 'line\nbreak\ttab', '  spaces ', 'x'.repeat(70_000), 'plain secrets.value', '\u0000nul', '{"json":true}']
  for (const [i, v] of values.entries()) {
    eq('save', await A.call('save', 'v' + i, v), { ok: null })
    eq('value ' + i, await B.call('value', 'v' + i), { ok: v })
    const sealed: any = await B.call('seal', v)
    eq('seal ' + i, await A.call('open', sealed.ok), { ok: v })
  }
  for (const name of ['', '.hidden', 'a'.repeat(64), 'a'.repeat(65), 'has space', 'ok.name-1_', 'é', 'a\n']) await both('save name ' + JSON.stringify(name.slice(0, 12)), 'save', name, 'v')
  await both('unknown secret', 'value', 'missing')
  for (const bad of ['enc:v1:', 'enc:v1:!!!!', 'enc:v1:AAAA', 'enc:v1:' + 'A'.repeat(80), 'not encrypted', '']) {
    const [a, b]: any[] = [await A.call('open', bad), await B.call('open', bad)]
    eq('open ' + bad.slice(0, 14), 'error' in b ? 'error' : b.ok, 'error' in a ? 'error' : a.ok)
  }
  const strip = (r: any) => ({ ...r.ok, secrets: r.ok.secrets.map(({ updated_at: _, updated: __, ...s }: any) => s) })
  eq('list', strip(await B.call('list')), strip(await A.call('list')))

  const link: any = await B.call('requestLink', 'asked', 'Label')
  eq('request link', /^https:\/\/blob\.test\/secret\/req_[0-9a-f]{48}$/.test(link.ok?.url), true)
  eq('request expiry', Math.abs(link.ok?.expiresAt - Date.now() / 1000 - 3600) < 3, true)
  const shared: any = await A.call('share', 'v0', '', 'label', 5)
  const again: any = await B.call('share', 'v1', '', 'label', 100_000)
  writeFileSync(join(dir, 'note.txt'), 'file 🎉')
  const fromFile: any = await B.call('share', '', 'note.txt', '', 0)
  eq('shared file is deleted', existsSync(join(dir, 'note.txt')), false)
  for (const s of [shared, again, fromFile]) eq('share placeholder', /^\[share:[0-9a-f]{16}\]$/.test(s.ok), true)
  for (const message of ['no shares', `a ${shared.ok} b ${again.ok} c ${fromFile.ok}`, `${shared.ok}${shared.ok}`, `[share:[share:x y]${shared.ok}`, '[share:]', '[share:unknown]', '[share:', 'မြန်မာ ' + shared.ok + ' 🎉'])
    await both('expand ' + message.slice(0, 40), 'expandShares', message)
  await both('share too big', 'share', 'v4', '', '', 5)

  const session: any = await A.call('login', 'first password')
  eq('session format', /^[0-9a-f]{64}$/.test(session.ok), true)
  eq('session works on the other side', await B.call('state', session.ok), { ok: 'authenticated' })
  eq('session in capitals', await B.call('state', session.ok.toUpperCase()), await A.call('state', session.ok.toUpperCase()))
  for (const s of ['', 'zz', '0'.repeat(64), 'g'.repeat(64)]) await both('bad session ' + s.slice(0, 4), 'state', s)
  await both('wrong password', 'login', 'nope')
  await both('empty password', 'login', '')
  eq('logout', await B.call('logout', session.ok), { ok: null })
  eq('signed out everywhere', await A.call('state', session.ok), { ok: 'unauthenticated' })
  const kept: any = await B.call('login', 'first password')
  await both('change with wrong password', 'changePassword', 'nope', 'x')
  await both('change to blank', 'changePassword', 'first password', '   ')
  eq('blank change keeps sessions', await A.call('state', kept.ok), { ok: 'authenticated' })
  eq('change password', await B.call('changePassword', 'first password', 'second 🎉'), { ok: null })
  eq('change signs out', await A.call('state', kept.ok), { ok: 'unauthenticated' })
  eq('old password fails', await A.call('login', 'first password'), { error: 'Invalid password', status: 401 })
  eq('new password works', 'ok' in (await A.call('login', 'second 🎉')), true)

  await both('rekey with wrong key', 'rekey', 'nope', 'key-2')
  const count = every(file).length
  eq('rekey count', await B.call('rekey', 'key-1', 'key-2'), { ok: count })
  eq('old key fails', await A.call('unlock', 'key-1', null, false), { error: 'Incorrect encryption key or corrupt data', status: 401 })
  eq('new key works', await A.call('unlock', 'key-2', null, false), { ok: null })
  await opens('after rekey')
  eq('rekey back', await A.call('rekey', 'key-2', 'key-3'), { ok: count })
  eq('unlock again', await B.call('unlock', 'key-3', null, false), { ok: null })
  await opens('after second rekey')
}

for (const flip of [false, true]) {
  const dir = join(data, 'vault-' + Number(flip))
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const ts = typescript(dir)
  await ts.call('state', '')
  const other = bloodSide(dir)
  try {
    await (flip ? scenario(other, ts, dir) : scenario(ts, other, dir))
  } finally {
    await Promise.all([ts.close(), other.close()])
  }
  if (!failures.length) rmSync(dir, { recursive: true, force: true })
}
console.log(`vault: ${passed} checks passed, ${failures.length} failed`)
for (const f of failures.slice(0, 15)) console.log('  ' + f)
process.exit(failures.length ? 1 : 0)
