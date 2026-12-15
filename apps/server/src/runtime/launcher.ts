import { Console, Effect, FileSystem } from 'effect'
import { ChildProcess } from 'effect/process'
import { lock, type ServiceOptions } from '../service.ts'
import {
  binary,
  pointLinks,
  readRequest,
  runtimeDir,
  state,
  stateFile,
  write,
  type State,
  type Request,
} from './state.ts'

const dbFiles = ['agent.db', 'agent.db-wal', 'agent.db-shm']
const snapshot = Effect.fn('Launcher.snapshot')(function* (
  dir: string,
  data: string,
  restore: boolean,
) {
  const fs = yield* FileSystem.FileSystem
  yield* lock(data)
  const backup = dir + '/db-backup'
  if (!restore) {
    yield* fs.remove(backup, { recursive: true, force: true })
    yield* fs.makeDirectory(backup, { mode: 0o700 })
  }
  for (const name of dbFiles) {
    const db = data + '/' + name
    const saved = backup + '/' + name
    if (restore) {
      if (yield* fs.exists(saved)) yield* fs.copyFile(saved, db)
      else yield* fs.remove(db, { force: true })
    } else if (yield* fs.exists(db)) yield* fs.copyFile(db, saved)
  }
}, Effect.scoped)

const prepare = Effect.fn('Launcher.prepare')(function* (
  dir: string,
  current: State,
  request: Request,
) {
  yield* snapshot(dir, current.dataDir, false)
  const next = { ...current, trial: request }
  yield* write(stateFile(dir), next)
  yield* (yield* FileSystem.FileSystem).remove(dir + '/update.json', { force: true })
  return next
})
const finish = Effect.fn('Launcher.finish')(function* (
  dir: string,
  current: State,
  success: boolean,
) {
  const trial = current.trial
  if (!trial) return current
  const fs = yield* FileSystem.FileSystem
  if (!success) yield* snapshot(dir, current.dataDir, true)
  const activeVersion = success ? trial.version : current.activeVersion
  const target = success ? binary(dir, activeVersion) : current.binary
  const next = { ...current, activeVersion, binary: target, trial: null }
  yield* pointLinks(dir, target)
  yield* fs.remove(dir + '/update.json', { force: true })
  yield* write(stateFile(dir), next)
  const result = success ? 'ok' : 'Startup failed. Rolled back to ' + activeVersion
  yield* write(dir + '/result-' + trial.id, result)
  yield* Console.log(success ? 'Activated ' + activeVersion : result)
  yield* fs.remove(dir + '/db-backup', { recursive: true, force: true })
  return next
})
const runChild = Effect.fn('Launcher.child')(function* (
  dir: string,
  current: State,
  options: ServiceOptions,
) {
  const fs = yield* FileSystem.FileSystem
  const executable = current.trial ? binary(dir, current.trial.version) : current.binary
  const ready = dir + '/ready'
  yield* fs.remove(ready, { force: true })
  const child = yield* ChildProcess.make(
    executable,
    [
      ...(executable === process.execPath && !Bun.isStandaloneExecutable
        ? ['--no-env-file', Bun.main]
        : []),
      '--data-dir',
      options.dataDir,
      '--workspace',
      options.workspace,
      '--skills-dir',
      options.skillsDir,
      'serve',
      '--web',
      options.web,
      ...(options.publicUrl ? ['--public-url', options.publicUrl] : []),
    ],
    {
      extendEnv: true,
      env: { BLOB_1_READY_FILE: ready },
      stdin: 'ignore',
      stdout: 'inherit',
      stderr: 'inherit',
      forceKillAfter: '5 seconds',
    },
  )
  const started = Effect.gen(function* () {
    while (!(yield* fs.exists(ready))) {
      if (!(yield* child.isRunning)) return false
      yield* Effect.sleep('100 millis')
    }
    return yield* child.isRunning
  })
  if (
    !(yield* started.pipe(
      Effect.timeoutOrElse({ duration: '45 seconds', orElse: () => Effect.succeed(false) }),
    ))
  )
    return 'failed'
  if (current.trial) yield* finish(dir, current, true)
  while (yield* child.isRunning) {
    if (yield* fs.exists(dir + '/update.json')) return 'update'
    yield* Effect.sleep('1 second')
  }
  return 'exit'
}, Effect.scoped)

export const launcher = Effect.fn('Launcher.run')(function* (options: ServiceOptions) {
  const dir = yield* runtimeDir
  const fs = yield* FileSystem.FileSystem
  yield* lock(dir, 'launcher.lock')
  let current: State = yield* state(dir, options.dataDir)
  if (current.trial) current = yield* finish(dir, current, false)
  yield* write(stateFile(dir), current)
  if (yield* fs.exists(dir + '/staged.json'))
    yield* fs.rename(dir + '/staged.json', dir + '/update.json')
  while (true) {
    if (yield* fs.exists(dir + '/update.json')) {
      const request = yield* readRequest(dir + '/update.json')
      current = yield* prepare(dir, current, request)
    }
    const outcome = yield* runChild(dir, current, options).pipe(
      Effect.catch(e => Effect.logError(e).pipe(Effect.as('failed'))),
    )
    current = yield* state(dir, options.dataDir)
    if (current.trial) current = yield* finish(dir, current, false)
    else if (outcome !== 'update') {
      yield* Console.error('Server exited. Restarting in 2 seconds.')
      yield* Effect.sleep('2 seconds')
    }
  }
}, Effect.scoped)
