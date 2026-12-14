import { closeAppPanels } from '../web/workspace.ts'
import { miniAppRoutes } from './appRoutes.ts'
import { Duration, Effect, FiberMap, Path, Schedule, Stream } from 'effect'
import { ChildProcess } from 'effect/process'
import { SqlClient } from 'effect/sql'
import { connections } from './connections.ts'
import { openThread } from './thread.ts'
import { readExtension, mint, register, view, type ExtensionRow } from './store.ts'
import { Changes, Settings, changed, problem } from '../shared/services.ts'
import { json, stringList } from '../shared/encoding.ts'
import { ok, rpc } from '../web/rpc.ts'
import { dynamic, notifyHome, proxy } from './calls.ts'
import { availability } from './protocol.ts'

export const extensions = Effect.gen(function* () {
  const processes = yield* FiberMap.make<string>()
  const { peers, close, session, connect, functions } = yield* connections
  const logs = new Map<string, string[]>()
  const sql = yield* SqlClient.SqlClient
  const settings = yield* Settings
  const path = yield* Path.Path
  const changes = yield* Changes
  const start = Effect.fn('Extension.start')(function* (id: string) {
    const row = yield* readExtension(id)
    if (row.kind === 'remote') return yield* problem('Remote extensions run on their own host')
    yield* FiberMap.remove(processes, id)
    yield* sql`update extensions set enabled=1 where id=${id}`
    if (row.kind === 'ui') return ok
    const args = yield* stringList(row.args)
    const cwd = path.resolve(settings.workspace, row.cwd ?? '.')
    const log = (line: string) => logs.set(id, [...(logs.get(id) ?? []), line].slice(-200))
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
    yield* sql`update extensions set enabled=0 where id=${id}`
    yield* closeAppPanels(id)
    yield* FiberMap.remove(processes, id)
    yield* close(id)
    return ok
  })
  const list = Effect.fn('Extensions.list')(function* (icons = false) {
    const rows = yield* sql<ExtensionRow>`select * from extensions order by id`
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
  const routes = [
    ...miniAppRoutes(functions),
    rpc('extensions.list', p => list(p.icons)),
    rpc('extensions.register', p =>
      register(p).pipe(Effect.tap(() => (p.kind !== 'remote' ? start(p.id) : Effect.void))),
    ),
    rpc('extensions.start', p => start(p.id)),
    rpc('extensions.stop', p => stop(p.id)),
    rpc('extensions.restart', p => stop(p.id).pipe(Effect.andThen(start(p.id)))),
    rpc('extensions.logs', p =>
      Effect.succeed({ lines: (logs.get(p.id) ?? []).slice(-(p.lines ?? 80)) }),
    ),
    rpc('extensions.remove', p =>
      Effect.gen(function* () {
        yield* FiberMap.remove(processes, p.id)
        yield* close(p.id)
        logs.delete(p.id)
        yield* sql`delete from extensions where id=${p.id}`
        yield* closeAppPanels(p.id)
        return ok
      }),
    ),
    rpc('extensions.setSecrets', p =>
      Effect.gen(function* () {
        yield* sql`update extensions set allowed_secrets=${yield* json(p.secrets)} where id=${p.id}`
        yield* update
        return ok
      }),
    ),
    rpc('extensions.setHttp', p =>
      sql`update extensions set http_enabled=${Number(p.enabled)} where id=${p.id}`.pipe(
        Effect.as(ok),
      ),
    ),
    rpc('extensions.rotateToken', p => mint(p.id).pipe(Effect.tap(() => close(p.id)))),
  ] as const
  const startup = Effect.gen(function* () {
    for (const { id } of yield* sql<{
      id: string
    }>`select id from extensions where kind in ('thread','local') and enabled=1`)
      yield* start(id)
  })
  return {
    routes,
    functions,
    connect,
    notifyHome: (message: number, text: string) => notifyHome(peers, message, text),
    proxy: (url: URL) => proxy(peers, url),
    dynamic: (scope: 'chat' | 'task') => dynamic(peers, scope),
    startup,
    list: list(),
  }
})
