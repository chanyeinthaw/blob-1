/** Runs the same file tools and commands in two equal folders, then compares the answers and the files. */
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Effect, Layer } from 'effect'
import { BunCrypto, BunServices } from '@effect/platform-bun'
import { Environment } from '@blob-1/environment'
import { LocalEnvironmentLive } from '@blob-1/environment/local'
import { Settings } from '@blob-1/shared'
import { Random } from './calls.ts'
import { data, show } from './common.ts'
import { runBlood, type PlannedCall } from './sides.ts'

const args = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')))
const seed = Number(args.seed ?? 1)
const r = new Random(seed)
const maybe = <T>(p: number, make: () => T) => (r.next() < p ? make() : undefined)
const work = join(data, 'environment-' + seed)
rmSync(work, { recursive: true, force: true })

/** Both servers work in a folder with the same name, one after the other, so paths in answers match. */
const pieces = ['alpha', 'beta', '\n', '\r\n', '\n\n', 'မင်္ဂလာပါ', '🎉', ' ', 'x'.repeat(50), '\t']
const text = (n = 12) => Array.from({ length: r.below(n) }, () => r.pick(pieces)).join('')
const files: Record<string, string | Uint8Array> = {
  'a.txt': text(40),
  'b.txt': text(40),
  'crlf.txt': 'one\r\ntwo\r\nthree\r\ntwo\r\n',
  'bom.txt': '\ufeffstart\nend',
  'long.txt': Array.from({ length: 2500 }, (_, i) => 'line ' + i).join('\n'),
  'wide.txt': ('日本語'.repeat(400) + '\n').repeat(30),
  'empty.txt': '',
  'bad.txt': new Uint8Array([104, 105, 0xff, 0xc3, 10, 0xe2, 0x82, 33]),
  'binary.dat': new Uint8Array([1, 0, 2]),
  'pic.PNG': new Uint8Array([137, 80, 0, 255]),
  'dir/inner.jpeg': new Uint8Array([1, 2]),
}
const names = [...Object.keys(files), 'missing.txt', 'dir', 'new/deep/file.txt', './a.txt', '../work/b.txt', 'dir/../a.txt', '.png']
const snippet = (name: string) => {
  const source = files[name]
  if (typeof source !== 'string' || !source.length || r.next() < 0.15) return r.pick(['alpha', 'nope', '', '\n', 'two', 'two\nthree', 'two\r\nthree'])
  const from = r.below(source.length)
  return source.slice(from, from + 1 + r.below(30)).toWellFormed().replaceAll('\ufffd', '')
}
/** Quick commands, then ones about exit codes, long output, time limits, and what is left running. */
const commands = [
  'echo hi', 'pwd | sed "s/.*\\///"', 'echo out; echo err >&2; echo out again; echo err again >&2', 'exit 3', 'false', 'printf "no newline"', 'cat a.txt', 'cat bad.txt', 'ls', 'nosuchcommand 2>/dev/null', 'printf "a\\0b"',
  'echo "[$BLOB_1_APP_KEY][$BLOB_EXTENSIONS_DIR]" | sed "s#/.*/extensions#EXT#"', 'cat', 'read x; echo "got $x"', 'echo မင်္ဂလာပါ 🎉', 'kill -9 $$', 'kill -TERM $$', 'seq 1 2000', 'seq 1 2001', 'seq 1 5000',
  'head -c 51200 /dev/zero | tr "\\0" x', 'head -c 51201 /dev/zero | tr "\\0" x', 'head -c 200000 /dev/zero | tr "\\0" y; echo end', 'for i in $(seq 9000); do echo 日本語; done', 'echo $((1+1)); exit 300', 'cd dir && ls', '',
  '(sleep 30; echo late > late.txt) > /dev/null 2>&1 & echo started', 'echo made > made.txt', 'trap "echo bye" EXIT; echo go',
]
const timed: [string, number][] = [['echo first; sleep 5; echo last', 0.2], ['sleep 5', 0.1], ['trap "" TERM; echo stubborn; sleep 5', 0.15], ['echo quick', 5], ['seq 1 3000; sleep 5', 0.3], ['sleep 5 & sleep 5', 0.1]]
const list: PlannedCall[] = []
const add = (fn: string, input: unknown) => list.push({ fn, args: [typeof input === 'string' ? input : JSON.stringify(input)] })
for (let i = 0; i < Number(args.count ?? 90); i++)
  r.pick<() => void>([
    () => add('read', { path: r.pick(names), offset: maybe(0.4, () => r.pick([1, 2, 5, 2400, 9999, 0, -1, 1.5])), limit: maybe(0.4, () => r.pick([0, 1, 3, 2000, 9999, -1])) }),
    () => add('read', { path: r.pick(names) }),
    () => add('write', { path: r.pick(names), content: text() }),
    () => {
      const path = r.pick(names)
      add('edit', { path, edits: Array.from({ length: r.pick([0, 1, 1, 1, 2, 3]) }, () => ({ oldText: snippet(path), newText: text(4) })) })
    },
    () => add('bash', { command: r.pick(commands), timeout: maybe(0.1, () => r.pick([10, 0, -1, 1e10])) }),
    () => add('bash', { command: r.pick(commands) }),
    () => add(r.pick(['read', 'write', 'edit', 'bash']), r.pick<unknown>(['{', '[]', {}, { path: 5 }, { path: 'a.txt' }, { command: 1 }])),
  ])()
for (const [command, timeout] of timed) if (r.next() < 0.3) add('bash', { command, timeout })

const prepare = () => {
  const dir = join(work, 'work')
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(join(dir, 'dir'), { recursive: true })
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content)
  return dir
}
const collect = (dir: string) =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true })
      .map(String)
      .filter(f => !/agent\.db/.test(f) && statSync(join(dir, f)).isFile())
      .sort()
      .map(f => [f, readFileSync(join(dir, f)).toString('latin1')]),
  )

process.env.BLOB_1_APP_KEY = 'must not leak'
let dir = prepare()
const services = Layer.mergeAll(BunServices.layer, BunCrypto.layer, Layer.succeed(Settings, { dataDir: dir, workspace: dir, skillsDir: dir, publicUrl: null, extensionUrl: '' }))
const outputs = /Full output: (\S+)/
/** The saved output of a long command, in place of its random file name. */
const reveal = (answer: string) => {
  const file = outputs.exec(answer)?.[1]
  if (!file) return answer
  const saved = readFileSync(file)
  rmSync(join(file, '..'), { recursive: true, force: true })
  return answer.replace(file, `${saved.length} bytes, ${Bun.hash(saved)}`)
}
const ts = (await Effect.runPromise(
  Effect.gen(function* () {
    const env = yield* Environment
    return yield* Effect.forEach(list, ({ fn, args }) =>
      Effect.suspend(() => (env as any)[fn](JSON.parse(args[0])) as Effect.Effect<any, any>).pipe(
        Effect.map((ok: any) => ({ ok: fn === 'read' ? (typeof ok === 'string' ? { text: ok, images: [] } : { text: ok.content, images: ok.images.map((i: any) => i.mime + ':' + Buffer.from(i.data).toString('hex')) }) : fn === 'bash' ? reveal(ok) : ok })),
        Effect.catchCause(cause => Effect.succeed({ error: String((cause as any).reasons?.[0]?.error?.message ?? cause) })),
      ),
    )
  }).pipe(Effect.provide(LocalEnvironmentLive.pipe(Layer.provideMerge(services)))) as Effect.Effect<any[]>,
)) as any[]
const left = collect(dir)
dir = prepare()
const started = performance.now()
const blood = (await runBlood(work, list.map(c => ({ fn: 'env.' + c.fn, args: c.args })), 'env', dir)).map((x, i) => (list[i]!.fn === 'bash' && 'ok' in x ? { ok: reveal(x.ok) } : x))
const took = Math.round(performance.now() - started)
const right = collect(dir)

/** The tools' own messages must match. File system and schema errors come from the libraries, so failing is enough. */
const own = /^(Cannot read binary|Offset exceeds|Each edit|Overlapping|No changes)/
const plain = (v: any) => ('error' in v ? (own.test(v.error) ? 'error ' + v.error : 'error') : show(v.ok))
/** Blood keeps the order of a command's two output streams. TypeScript reads them separately, so its order varies. */
const unordered = (c: PlannedCall, v: any) => (c.args[0].includes('>&2') && 'ok' in v ? { ok: v.ok.split('\n').sort().join('\n') } : v)
const failures = list.flatMap((c, i) => {
  const [a, b] = [plain(unordered(c, ts[i])), plain(unordered(c, blood[i]))]
  if (a === b) return []
  let from = 0
  while (a[from] === b[from]) from++
  from = Math.max(0, from - 60)
  return [`#${i} ${c.fn}(${c.args[0].slice(0, 160)})\n    ts    ${a.slice(from, from + 200)} ${ts[i].error ?? ''}\n    blood ${b.slice(from, from + 200)} ${blood[i].error ?? ''}`]
})
for (const f of new Set([...Object.keys(left), ...Object.keys(right)])) if (left[f] !== right[f]) failures.push(`file ${f} differs: ${JSON.stringify(left[f]?.slice(0, 80))} vs ${JSON.stringify(right[f]?.slice(0, 80))}`)
const failed = ts.filter(x => 'error' in x).length
console.log(`environment ${seed}: ${list.length} calls, ${failed} expected errors, Blood took ${took} ms, ${failures.length} differences`)
for (const f of failures.slice(0, Number(args.show ?? 6))) console.log('  ' + f)
if (args.errors) for (const [i, c] of list.entries()) if ('error' in blood[i]) console.log('  ', c.args[0].slice(0, 90), '\n      ts:', ts[i].error?.split('\n')[0].slice(0, 110), '\n      blood:', blood[i].error)
if (!failures.length) rmSync(work, { recursive: true, force: true })
process.exit(failures.length ? 1 : 0)
