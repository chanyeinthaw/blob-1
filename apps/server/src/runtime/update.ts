import { Console, Effect, FileSystem, Option, Schema, Stream } from 'effect'
import { SecureRandom } from 'effect/crypto'
import { ChildProcess } from 'effect/process'
import { problem } from '@blob-1/shared'
import installer from '../../../../scripts/install.sh' with { type: 'text' }
import { lock } from '../service.ts'
import { binary, pointLinks, Release, runtimeDir, state, stateFile, write } from './state.ts'

const isRelease = Schema.is(Release)
const decodeResult = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.String))
const hasRequest = Effect.fn('Update.hasRequest')(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem
  return (yield* fs.exists(dir + '/update.json')) || (yield* fs.exists(dir + '/staged.json'))
})
const downgrade = (from: string, to: string) => from !== '0.0.0' && Bun.semver.order(to, from) < 0
const stage = Effect.fn('Update.stage')(function* (
  dir: string,
  requested: string,
  channel: string,
  browser: boolean,
) {
  const fs = yield* FileSystem.FileSystem
  const scratch = yield* fs.makeTempDirectoryScoped({ directory: dir })
  const script = scratch + '/install.sh'
  yield* fs.writeFileString(script, installer)
  const install = yield* ChildProcess.make('sh', [script], {
    extendEnv: true,
    stdout: 'inherit',
    stderr: 'inherit',
    stdin: 'ignore',
    env: {
      BLOB_1_APP_KEY: undefined,
      BLOB_1_HOME: scratch,
      BLOB_1_INSTALL_BIN_DIR: scratch + '/bin',
      BLOB_1_VERSION: requested,
      BLOB_1_CHANNEL: channel,
      BLOB_1_INSTALL_BROWSER: browser ? '1' : undefined,
      TERM: 'dumb',
    },
  })
  if ((yield* install.exitCode) !== 0)
    return yield* problem('Release download or verification failed')
  const root = scratch + '/runtime/versions'
  const target = (yield* fs.readDirectory(root)).find(isRelease)
  if (!target) return yield* problem('Missing release version')
  const probe = yield* ChildProcess.make(root + '/' + target + '/blob-1', ['--version'], {
    env: { BLOB_1_APP_KEY: undefined },
    extendEnv: true,
  })
  const output = (yield* probe.stdout.pipe(Stream.decodeText(), Stream.runCollect)).join('').trim()
  if ((yield* probe.exitCode) !== 0 || output !== 'blob-1 v' + target)
    return yield* problem('Release version mismatch')
  const dest = dir + '/versions/' + target
  if (!(yield* fs.exists(dest))) yield* fs.rename(root + '/' + target, dest)
  else if ((yield* fs.readFileString(dest + '/.install-complete')).trim() !== target)
    return yield* problem('Incomplete release directory')
  return target
}, Effect.scoped)

const waitForResult = Effect.fn('Update.wait')(
  function* (file: string) {
    const fs = yield* FileSystem.FileSystem
    while (!(yield* fs.exists(file))) yield* Effect.sleep('250 millis')
    const result = yield* decodeResult(yield* fs.readFileString(file))
    yield* fs.remove(file)
    if (result !== 'ok') return yield* problem(result)
  },
  Effect.timeoutOrElse({
    duration: '90 seconds',
    orElse: () =>
      Effect.fail(
        problem(
          'No launcher acknowledgement. The staged update will be checked on launcher startup.',
        ),
      ),
  }),
)

export const update = Effect.fn('Update.apply')(function* (
  dataDir: string,
  options: {
    version: Option.Option<string>
    channel: string
    allowDowngrade: boolean
    noRestart: boolean
  },
) {
  const dir = yield* runtimeDir
  const fs = yield* FileSystem.FileSystem
  yield* lock(dir, 'update.lock')
  const current = yield* state(dir, dataDir)
  const request = dir + '/update.json'
  const staged = dir + '/staged.json'
  if (current.trial || (yield* hasRequest(dir)))
    return yield* problem('An update is pending. Start the launcher to finish it.')
  const target = yield* stage(
    dir,
    Option.getOrElse(options.version, () => ''),
    options.channel,
    yield* fs.exists(dir + '/versions/' + current.activeVersion + '/browser'),
  )
  if (target === current.activeVersion) return yield* Console.log('Already on ' + target)
  if (!options.allowDowngrade && downgrade(current.activeVersion, target))
    return yield* problem('Use --allow-downgrade to install an older version')
  const id = yield* (yield* SecureRandom.SecureRandom).uuidV4()
  const managed = yield* fs.exists(stateFile(dir))
  if (!managed) {
    if (!(yield* fs.exists(dir + '/launchers')))
      return yield* problem('Start blob-1 launcher first or install using scripts/install.sh')
    yield* pointLinks(dir, binary(dir, target))
    return yield* Console.log(
      'Updated CLI to ' + target + '. Start blob-1 launcher for supervised updates.',
    )
  }
  yield* write(options.noRestart ? staged : request, {
    id,
    version: target,
    allowDowngrade: options.allowDowngrade,
  })
  if (options.noRestart)
    return yield* Console.log('Staged ' + target + ' for the next launcher start')
  yield* waitForResult(dir + '/result-' + id)
  yield* Console.log('Updated to ' + target)
}, Effect.scoped)
