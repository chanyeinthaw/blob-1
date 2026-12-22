/** Installs, reads and removes the same skills on both sides, with a local server in GitHub's place. */
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { Effect, Layer } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { BunCrypto, BunServices } from '@effect/platform-bun'
import { Settings } from '@blob-1/shared'
import { saveDirectory, seed as seedSkill, skillOperations, skills } from '@blob-1/skills'
import { sqliteLayer } from '@blob-1/storage/sqlite'
import { Random } from './calls.ts'
import { data, dump, show } from './common.ts'
import { runBlood, type PlannedCall } from './sides.ts'

const args = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')))
const seed = Number(args.seed ?? 1)
const r = new Random(seed)
const work = join(data, 'skills-' + seed)
rmSync(work, { recursive: true, force: true })

const names = ['alpha', 'beta', 'gamma', 'delta skill', 'မြန်မာ']
const header = () =>
  r.pick<() => string>([
    () => `---\nname: ${r.pick(names)}\ndescription: ${r.pick(['Does things', '"quoted"', "it's: fine", 'မင်္ဂလာပါ'])}\n---\nBody`,
    () => `---\nname: ${r.pick(names)}\ndescription: Does things\n---\nBody`,
    () => `---\r\nname: '${r.pick(names)}'\r\ndescription: windows\r\n---\r\nBody`,
    () => `\ufeff---\nname: ${r.pick(names)}\nother: x\ndescription: marked\n---`,
    () => `---\ndescription: first\nname: ${r.pick(names)}\nname: second\n---\n`,
    () => r.pick(['', '---\n---\n', 'no header', '---\nname: x\n---\nbody', '---\nname: a/b\ndescription: d\n---\n', '---\nname: .x\ndescription: d\n---\n', '---\nname: open\ndescription: d\n', '---\nname: x\ndescription: d\n----\n', '---\nname:\ndescription: d\n---\n', "---\nname: \"\ndescription: d\n---\n"]),
  ])()
type Tree = Record<string, { content: string | Uint8Array; mode?: number }>
const extras = (): Tree => ({
  ...(r.next() < 0.5 && { 'references/a.md': { content: 'ref ' + r.below(9) } }),
  ...(r.next() < 0.3 && { 'run.sh': { content: '#!/bin/sh\n', mode: 0o755 } }),
  ...(r.next() < 0.3 && { 'deep/er/x.bin': { content: new Uint8Array([0, 255, r.below(9)]) } }),
})
const skill = (prefix: string): Tree => Object.fromEntries(Object.entries({ 'SKILL.md': { content: header() }, ...extras() }).map(([k, v]) => [prefix + k, v]))

/** A `.tar.gz` like GitHub's, with a root folder and a commit comment. */
const tarball = (files: Tree) => {
  const blocks: Buffer[] = []
  const entry = (name: string, type: string, content: Uint8Array, mode: number) => {
    const h = Buffer.alloc(512)
    h.write(name, 0, 100)
    h.write(mode.toString(8).padStart(7, '0') + '\0', 100)
    h.write('0000000\0' + '0000000\0', 108)
    h.write(content.length.toString(8).padStart(11, '0') + '\0', 124)
    h.write('00000000000\0', 136)
    h.write('        ', 148)
    h.write(type, 156)
    h.write('ustar\x0000', 257)
    h.write([...h].reduce((n, b) => n + b, 0).toString(8).padStart(6, '0') + '\0 ', 148)
    blocks.push(h, Buffer.from(content), Buffer.alloc((512 - (content.length % 512)) % 512))
  }
  entry('pax_global_header', 'g', Buffer.from('52 comment=' + 'a'.repeat(40) + '\n'), 0o666)
  entry('repo-abc/', '5', new Uint8Array(), 0o775)
  for (const [name, f] of Object.entries(files)) {
    if (name.startsWith('link:')) entry('repo-abc/' + name.slice(5), '2', new Uint8Array(), 0o777)
    else entry('repo-abc/' + name, '0', Buffer.from(f.content), f.mode ?? 0o664)
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]))
}
const commits: Record<string, Tree | 'broken' | 'missing'> = {
  ['a'.repeat(40)]: { 'README.md': { content: 'hi' }, ...skill('skills/one/'), ...skill('skills/two/'), 'link:skills/one/link': { content: '' } },
  ['b'.repeat(40)]: skill(''),
  ['c'.repeat(40)]: { 'README.md': { content: 'nothing here' } },
  ['d'.repeat(40)]: 'broken',
  ['e'.repeat(40)]: 'missing',
  ['f'.repeat(40)]: { ...skill('packs/x/'), ...skill('packs/x/nested/'), ...skill('packs/xy/') },
}
const refs: Record<string, string> = { HEAD: 'a', main: 'a', 'feature/new-skills': 'f', v1: 'b', empty: 'c', broken: 'd', missing: 'e' }
const requests: Record<'ts' | 'blood', string[]> = { ts: [], blood: [] }
const github = Bun.serve({
  port: 0,
  fetch(q) {
    const [, side, host, ...rest] = new URL(q.url).pathname.split('/')
    requests[side as 'ts' | 'blood'].push(host + '/' + rest.join('/') + ' ' + q.headers.get('user-agent'))
    if (host === 'api.github.com') {
      const ref = decodeURIComponent(rest[4] ?? '')
      if (rest[1] === 'private') return new Response('no', { status: 403 })
      return refs[ref] ? Response.json({ sha: refs[ref]!.repeat(40), extra: 1 }) : new Response('no', { status: ref.length % 2 ? 422 : 404 })
    }
    const tree = commits[rest[3] ?? '']
    if (!tree || tree === 'missing') return new Response('no', { status: 404 })
    return new Response(tree === 'broken' ? 'not gzip' : new Uint8Array(tarball(tree)))
  },
})
const base = `http://localhost:${github.port}`

/** No loose files in `own`: one makes the TypeScript list fail, and Blood skips it. */
const local: Record<string, Tree> = { workspace: { ...skill('mine/'), ...skill('linked/'), 'plain/readme.txt': { content: 'x' } }, own: { ...skill('own-a/'), ...skill('own-b/'), ...skill('.hidden/'), 'no-skill/x.txt': { content: 'x' } } }
const prepare = (side: string) => {
  const dir = join(work, side)
  for (const [folder, tree] of Object.entries(local))
    for (const [name, f] of Object.entries(tree)) {
      const file = join(dir, folder, name)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, f.content)
      chmodSync(file, f.mode ?? 0o644)
    }
  /** Two folders with one skill name: TypeScript takes the first on disk and Blood the first by name. */
  writeFileSync(join(dir, 'own/own-b/SKILL.md'), '---\nname: own-b\ndescription: Mine\n---\n')
  symlinkSync('/etc/hostname', join(dir, 'workspace/linked/link'))
  return dir
}
const collect = (dir: string) =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true })
      .map(String)
      .filter(f => !/^agent\.db/.test(f) && existsSync(join(dir, f)) && statSync(join(dir, f)).isFile())
      .sort()
      .map(f => [f, (statSync(join(dir, f)).mode & 0o777).toString(8) + ' ' + readFileSync(join(dir, f)).toString('base64')]),
  )

const list: PlannedCall[] = [{ fn: 'restore', args: [] }, { fn: 'seed', args: ['---\nname: extension-dev\ndescription: Built in\n---\nx', '# protocol'] }]
const add = (fn: string, ...a: any[]) => list.push({ fn, args: a })
const known = () => r.pick([...names, 'extension-dev', 'second', 'own-a', 'nobody'])
const urls = ['https://github.com/o/r', 'https://github.com/o/r.git', 'https://www.github.com/o/r/', 'https://github.com/o/r/tree/main/skills', 'https://github.com/o/r/blob/main/skills/one/SKILL.md', 'https://github.com/o/r/tree/feature/new-skills/packs/x', 'https://github.com/o/r/tree/feature/new-skills', 'https://github.com/o/r/tree/v1', 'https://github.com/o/r/tree/empty', 'https://github.com/o/r/tree/broken', 'https://github.com/o/r/tree/missing', 'https://github.com/o/r/tree/no/such', 'https://github.com/o/private', 'https://gitlab.com/o/r', 'https://github.com/o', 'nope', 'https://github.com/o/r/issues/1', 'https://github.com/o/r/tree/main/skills/two?x=1#y', 'http://github.com/o/r', 'https://github.com/o/r/tree']
for (let i = 0; i < Number(args.count ?? 60); i++)
  r.pick<() => void>([
    () => add('list'),
    () => add('list'),
    () => add('read', known()),
    () => add('save', r.pick(['mine', './mine/', 'linked', 'plain', 'nowhere', '../own/own-a'])),
    () => add('adopt', known()),
    () => add('remove', known()),
    () => add('setMode', known(), r.pick(['both', 'chat', 'task', 'off'])),
    () => add('preview', r.pick(urls), r.pick(['', '', 'skills', 'packs/x', '/skills/one/', 'skills/one/SKILL.md'])),
    () => add('import', r.pick(['o/r', 'o/r', 'bad']), r.pick([...Object.keys(commits), 'A'.repeat(40), 'main']), r.pick([['skills/one'], ['skills/one', 'skills/two'], [''], ['packs/x'], ['packs/x/nested', 'nope'], []])),
    () => add('restore'),
  ])()

const dir = prepare('ts')
const run: Record<string, (...a: any[]) => Effect.Effect<any, any, any>> = {
  /** In TypeScript one function restores and seeds, so it runs in the `seed` call. */
  restore: () => Effect.succeed(null),
  seed: (skill, protocol) => seedSkill({ skill: Buffer.from(skill), protocol: Buffer.from(protocol) }).pipe(Effect.as(null)),
  list: () => skills,
  read: name => Effect.flatMap(skillOperations, o => o.read({ name })),
  save: folder => saveDirectory(folder).pipe(Effect.map(x => x.name)),
  adopt: name => Effect.flatMap(skillOperations, o => o.adopt({ name })).pipe(Effect.map((x: any) => x.name)),
  remove: name => Effect.flatMap(skillOperations, o => o.remove({ name })).pipe(Effect.as(null)),
  setMode: (name, mode) => Effect.flatMap(skillOperations, o => o.setMode({ name, mode })).pipe(Effect.as(null)),
  preview: (url, path) => Effect.flatMap(skillOperations, o => o.githubPreview({ url, path })),
  import: (repo, commit, folders) => Effect.flatMap(skillOperations, o => o.githubImport({ repo, commit, folders })).pipe(Effect.map((x: any) => x.imported)),
}
const rerouted = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(HttpClient.HttpClient, HttpClient.mapRequest(q => HttpClientRequest.setUrl(q, String(q.url).replace('https://', base + '/ts/')))),
).pipe(Layer.provide(FetchHttpClient.layer))
const ts = (await Effect.runPromise(
  Effect.forEach(list, ({ fn, args }) =>
    Effect.suspend(() => run[fn]!(...args)).pipe(
      Effect.map(ok => ({ ok })),
      Effect.catchCause((cause: any) => Effect.succeed({ error: String(cause.reasons?.[0]?.error?.message ?? cause) })),
    ),
  ).pipe(
    Effect.provide(Layer.mergeAll(sqliteLayer(dir), rerouted, BunServices.layer, BunCrypto.layer, Layer.succeed(Settings, { dataDir: dir, workspace: join(dir, 'workspace'), skillsDir: join(dir, 'own'), publicUrl: null, extensionUrl: '' }))),
  ) as Effect.Effect<any[]>,
)) as any[]
const other = prepare('blood')
const blood = await runBlood(other, list.map(c => ({ fn: 'skill.' + c.fn, args: c.args })), 'skills', base + '/blood')
github.stop(true)

/** This package's own messages must match. The rest come from the libraries. */
const own = /^(Invalid (GitHub|SKILL|skill|repository|archive path)|Use a repo|No accessible|No skills|Unknown|Missing SKILL|Symlink|Archive exceeds)/
/** Folders list in disk order in TypeScript and by name in Blood. */
const sorted = (fn: string, v: any) => (fn === 'list' ? [...v].sort((a, b) => (a.name < b.name ? -1 : 1)) : fn === 'read' ? { ...v, files: [...v.files].sort() } : v)
const plain = (fn: string, v: any) => ('error' in v ? (own.test(v.error) ? 'error ' + v.error : 'error') : show(sorted(fn, v.ok)).replaceAll(work + '/ts', 'DIR').replaceAll(work + '/blood', 'DIR'))
const failures: string[] = []
const differ = (what: string, a: string, b: string, note = '') => {
  if (a === b) return
  let from = 0
  while (a[from] === b[from]) from++
  from = Math.max(0, from - 80)
  failures.push(`${what}\n    ts    ${a.slice(from, from + 220)}\n    blood ${b.slice(from, from + 220)} ${note}`)
}
list.forEach((c, i) => differ(`#${i} ${c.fn}(${JSON.stringify(c.args).slice(0, 150)})`, plain(c.fn, ts[i]), plain(c.fn, blood[i]), `${ts[i].error ?? ''} | ${blood[i].error ?? ''}`))
differ('requests', show(requests.ts), show(requests.blood))
const [files, others] = [collect(dir), collect(other)]
for (const f of new Set([...Object.keys(files), ...Object.keys(others)])) differ('file ' + f, files[f] ?? 'missing', others[f] ?? 'missing')
const [left, right] = [dump(join(dir, 'agent.db')), dump(join(other, 'agent.db'))]
/** A folder's hash depends on the order its files were read in. */
const steady = (lines?: string[]) => (lines ?? []).map(l => l.replace(/"[0-9a-f]{64}"/, '"hash"'))
for (const [table, lines] of left.out) differ('table ' + table, show(steady(lines)), show(steady(right.out.get(table))))
const failed = ts.filter(x => 'error' in x).length
console.log(`skills ${seed}: ${list.length} calls, ${requests.ts.length} requests, ${failed} expected errors, ${failures.length} differences`)
for (const f of failures.slice(0, Number(args.show ?? 6))) console.log('  ' + f)
if (!failures.length) rmSync(work, { recursive: true, force: true })
process.exit(failures.length ? 1 : 0)
