import type { RequestPayload } from '@blob-1/contracts'
import { Context, Duration, Effect, FiberMap, Path, Schedule, Stream } from 'effect'
export { loadMiniApp } from './store.ts'
import { ChildProcess } from 'effect/process'
import { ExtensionStore } from '@blob-1/storage/extensions'
import { connections } from '../transports/connections.ts'
import { openThread } from '../transports/thread.ts'
import { readExtension, mint, register, view } from './store.ts'
import { Changes, Settings, changed, problem, ok } from '@blob-1/shared'
import { json, stringList } from '@blob-1/shared/encoding'
import { executeTool, notifyHome, prompts, proxy, searchTools, toolExtensions } from './calls.ts'
import { availability } from './dispatcher.ts'

export const extensions = Effect.gen(function* () {
  const processes = yield* FiberMap.make<string>()
  const { registry, peers, close, session, connect, functions, logs } = yield* connections
  const db = yield* ExtensionStore
  const settings = yield* Settings
  const path = yield* Path.Path
  const changes = yield* Changes
  const start = Effect.fn('Extension.start')(function* (id: string) {
    const row = yield* readExtension(id)
    if (row.kind === 'remote') return yield* problem('Remote extensions run on their own host')
    yield* FiberMap.remove(processes, id)
    yield* db.enable(id)
    const args = yield* stringList(row.args)
    const cwd = path.resolve(settings.workspace, row.cwd ?? '.')
    yield* logs.open(id)
    const log = (line: string) => logs.write(id, line)
    const run = Effect.scoped(
      Effect.gen(function* () {
        if (row.kind === 'thread')
          return yield* session(yield* readExtension(id), yield* openThread(id, log))
        if (!row.command) return yield* problem('Missing local command')
        const key = yield* mint(id)
        const proc = yield* ChildProcess.make(row.command, [...args], {
          cwd,
          extendEnv: true,
          env: {
            BLOB_1_APP_KEY: undefined,
            BLOB_EXTENSION_ID: id,
            BLOB_EXTENSION_URL: settings.extensionUrl,
            BLOB_EXTENSION_TOKEN: key.token,
          },
        })
        yield* proc.all.pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.runForEach(line =>
            Effect.sync(() => {
              log(line)
            }),
          ),
        )
        log('exit ' + (yield* proc.exitCode))
      }),
    )
    const attempt = run.pipe(
      Effect.catch(e =>
        Effect.sync(() => {
          log(e.message)
        }),
      ),
    )
    const backoff = Schedule.exponential('1 second').pipe(
      Schedule.modifyDelay(({ duration }) =>
        Effect.succeed(Duration.min(duration, Duration.seconds(30))),
      ),
    )
    yield* FiberMap.run(
      processes,
      id,
      (row.auto_restart ? attempt.pipe(Effect.repeat(backoff)) : attempt).pipe(
        Effect.ensuring(changed('extensions')),
      ),
    )
    return ok
  })
  const stop = Effect.fn('Extension.stop')(function* (id: string) {
    if ((yield* readExtension(id)).kind === 'remote')
      return yield* problem('Remote extensions run on their own host')
    yield* db.disable(id)
    yield* FiberMap.remove(processes, id)
    yield* close(id)
    return ok
  })
  const list = Effect.fn('Extensions.list')(function* (icons = false) {
    const rows = yield* db.list()
    return {
      publicUrl: settings.publicUrl,
      extensions: yield* Effect.forEach(rows, row =>
        view(row, peers.get(row.id), FiberMap.hasUnsafe(processes, row.id), icons),
      ),
    }
  })
  const update = Effect.gen(function* () {
    for (const peer of peers.values()) {
      if (!peer.declared.length) continue
      const state = yield* availability(
        peer,
        yield* stringList((yield* readExtension(peer.id)).allowed_secrets),
      )
      yield* peer.send({ type: 'secrets.updated', ...state }).pipe(Effect.ignore)
    }
    yield* changed('extensions')
  })
  yield* Stream.fromPubSub(changes).pipe(
    Stream.filter(t => t === 'secrets'),
    Stream.runForEach(() => update.pipe(Effect.catch(Effect.logError))),
    Effect.forkScoped,
  )
  const operations = {
    list: (p: RequestPayload<'extensions.list'>) => list(p.icons),
    register: (p: RequestPayload<'extensions.register'>) =>
      register(p).pipe(Effect.tap(() => (p.kind !== 'remote' ? start(p.id) : Effect.void))),
    start: (p: RequestPayload<'extensions.start'>) => start(p.id),
    stop: (p: RequestPayload<'extensions.stop'>) => stop(p.id),
    restart: (p: RequestPayload<'extensions.restart'>) =>
      stop(p.id).pipe(Effect.andThen(start(p.id))),
    logs: (p: RequestPayload<'extensions.logs'>) =>
      Effect.succeed({ lines: logs.tail(p.id, p.lines ?? 80) }),
    remove: Effect.fn('Extensions.remove')(function* (p: RequestPayload<'extensions.remove'>) {
      const row = yield* readExtension(p.id)
      if (row.origin === 'builtin')
        return yield* problem('Built-in extensions cannot be removed; disable or clone instead')
      yield* FiberMap.remove(processes, p.id)
      yield* close(p.id)
      logs.clear(p.id)
      yield* db.remove(p.id)
      return ok
    }),
    setSecrets: Effect.fn('Extensions.setSecrets')(function* (
      p: RequestPayload<'extensions.setSecrets'>,
    ) {
      yield* db.setSecrets(yield* json(p.secrets), p.id)
      yield* update
      return ok
    }),
    setHttp: (p: RequestPayload<'extensions.setHttp'>) =>
      db.setHttp(Number(p.enabled), p.id).pipe(Effect.as(ok)),
    rotateToken: (p: RequestPayload<'extensions.rotateToken'>) =>
      mint(p.id).pipe(Effect.tap(() => close(p.id))),
  }
  const startup = Effect.gen(function* () {
    for (const { id } of yield* db.startup()) yield* start(id)
  })
  return {
    operations,
    functions,
    connect,
    registry,
    notifyHome: (message: number, text: string, mention: readonly string[]) =>
      notifyHome(peers, message, text, mention),
    proxy: (url: URL) => proxy(peers, url),
    toolExtensions: (scope: 'chat' | 'task') => toolExtensions(peers, scope),
    searchTools: (
      scope: 'chat' | 'task',
      p: {
        readonly extension?: string | undefined
        readonly query?: string | undefined
        readonly offset?: number | undefined
      },
    ) => searchTools(peers, scope, p),
    executeTool: (
      scope: 'chat' | 'task',
      p: {
        readonly extension: string
        readonly tool: string
        readonly arguments?: Parameters<typeof executeTool>[2]['arguments']
        readonly timeout?: number | undefined
      },
      task?: string,
    ) => executeTool(peers, scope, p, task),
    prompts: (scope: 'chat' | 'task') => prompts(peers, scope),
    endTask: (task: string) =>
      Effect.forEach(
        [...peers.values()].filter(peer => peer.tools.some(t => t.scope !== 'chat')),
        peer => peer.send({ type: 'task.end', task }).pipe(Effect.catch(Effect.logWarning)),
        { discard: true },
      ),
    startup,
    list: list(),
  }
})

export class Extensions extends Context.Service<
  Extensions,
  Pick<
    Effect.Success<typeof extensions>,
    | 'functions'
    | 'list'
    | 'notifyHome'
    | 'toolExtensions'
    | 'searchTools'
    | 'executeTool'
    | 'prompts'
    | 'endTask'
  >
>()('@blob-1/extensions/runtime/extensions') {}
