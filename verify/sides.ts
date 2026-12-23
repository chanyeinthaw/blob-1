/** Runs calls through the TypeScript packages and through the Blood tool. */
import { join } from 'node:path'
import { Clock, ConfigProvider, Effect, Layer, ManagedRuntime, PubSub } from 'effect'
import { SqlClient } from 'effect/sql'
import { BunCrypto, BunServices } from '@effect/platform-bun'
import { Changes, Settings } from '@blob-1/shared'
import { expandShares, secret, secretOperations, share } from '@blob-1/secrets'
import { Language } from '@blob-1/llm'
import { openMemory } from '@blob-1/memory'
import { decodeMeta } from '@blob-1/memory/inputs'
import { Vault } from '@blob-1/secrets/vault'
import { sqliteLayer } from '@blob-1/storage/sqlite'
import { calls } from './calls.ts'
import { blood } from './common.ts'
import { fakeAnswer } from './fake.ts'

export interface PlannedCall {
  fn: string
  args: any[]
}

/** Storage calls, each in its own transaction, all in one process per side. */
export const runTypeScript = (dir: string, list: PlannedCall[]): Promise<any[]> =>
  Effect.runPromise(Effect.gen(function* () {
    const clock = yield* Clock.Clock
    return yield* Effect.forEach(list, ({ fn, args }) => {
      const call = calls[fn]!
      const fixed = call.now ? Object.assign(Object.create(clock), { currentTimeMillis: Effect.succeed(call.now(args) * 1000), currentTimeMillisUnsafe: () => call.now!(args) * 1000 }) : clock
      return call.run(...args).pipe(
        Effect.map(ok => ({ ok })),
        Effect.catch((e: any) => Effect.succeed({ error: e._tag === 'Problem' ? e.message : 'sql', status: e.status ?? 0, ...(process.env.CAUSES && { cause: String(e.reason?.cause ?? e.cause ?? e) }) })),
        Effect.provideService(Clock.Clock, fixed as any),
      )
    })
  }).pipe(
    Effect.provide(Layer.mergeAll(sqliteLayer(dir), Layer.effect(Changes, PubSub.sliding<string>(16)))),
    Effect.provide(BunServices.layer),
    Effect.scoped,
  ) as Effect.Effect<any[]>)

export const runBlood = async (dir: string, list: PlannedCall[], command = 'storage', option = ''): Promise<any[]> => {
  const p = Bun.spawn([blood, command, join(dir, 'agent.db'), option], {
    stdin: Buffer.from(list.map(c => JSON.stringify(c)).join('\n') + '\n'),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
  if (code !== 0) throw new Error('Blood exited with ' + code + ': ' + err.slice(-600))
  return out.trimEnd().split('\n').filter(Boolean).map(line => JSON.parse(line))
}

/** Live memory with the fake model. `idle` waits until no summary was saved for `tick` milliseconds, three times over. */
export const runTypeScriptMemory = (dir: string, list: PlannedCall[], tick: number): Promise<any[]> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const memory = yield* openMemory
      const sql = yield* SqlClient.SqlClient
      const run: Record<string, (...a: any[]) => Effect.Effect<any, any, any>> = {
        open: () => Effect.succeed(null),
        append: (kind, body, m) =>
          (m ? decodeMeta(m) : Effect.succeed(undefined)).pipe(
            Effect.flatMap(x => memory.append(kind, body, x)),
            Effect.map((a: any) => [a.first, a.meta?.missed?.length ?? -1]),
          ),
        settle: () => memory.settle,
        idle: () =>
          Effect.gen(function* () {
            let last = -1
            for (let still = 0; still < 3; ) {
              yield* Effect.sleep(tick)
              const [row] = yield* sql<{ n: number }>`select count(*) n from memory_nodes`
              still = row!.n === last ? still + 1 : 0
              last = row!.n
            }
            return null
          }),
        zoom: (id, n, at) => memory.zoom(id, n, at),
      }
      return yield* Effect.forEach(list, ({ fn, args }) =>
        run[fn]!(...args).pipe(
          Effect.map(ok => ({ ok })),
          Effect.catch((e: any) => Effect.succeed({ error: e.message, status: e.status ?? 0 })),
        ),
      )
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          sqliteLayer(dir),
          BunServices.layer,
          BunCrypto.layer,
          Layer.succeed(Language, fakeAnswer),
          Layer.effect(Changes, PubSub.sliding<string>(16)),
        ),
      ),
    ) as Effect.Effect<any[]>,
  )

/** The vault keeps its key in memory, so each side stays open and answers one call at a time. */
type Reply = { ok: any } | { error: string; status: number }
export interface Side {
  name: string
  call: (fn: string, ...args: any[]) => Promise<Reply>
  close: () => Promise<unknown>
}

export const typescript = (dir: string): Side => {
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

/** The Blood tool, kept open so that other things can happen between two calls. Names are `group.function`. */
export const spawnTool = (dir: string, command: string): Side & { pid: number } => {
  const p = Bun.spawn([blood, command, join(dir, 'agent.db'), command === 'vault' ? dir : ''], { stdin: 'pipe', stdout: 'pipe', stderr: process.env.LOGS ? 'inherit' : 'ignore' })
  const reader = p.stdout.getReader()
  const decoder = new TextDecoder()
  let text = ''
  return {
    name: 'blood',
    pid: p.pid,
    call: async (fn, ...args) => {
      p.stdin.write(JSON.stringify({ fn, args }) + '\n')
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

export const bloodSide = (dir: string): Side => {
  const tool = spawnTool(dir, 'vault')
  return { ...tool, call: (fn, ...args) => tool.call('vault.' + fn, ...args) }
}
