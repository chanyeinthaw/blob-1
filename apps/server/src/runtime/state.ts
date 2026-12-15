import { Config, Effect, FileSystem, Path, Schema } from 'effect'
import { json } from '@blob-1/shared/encoding'
import { problem } from '@blob-1/shared'
import { version } from '@blob-1/shared/version'

export const Release = Schema.String.check(
  Schema.isPattern(/^\d+\.\d+\.\d+(-latest\.\d{8}\.\d{4})?$/),
)
export const Request = Schema.Struct({
  version: Release,
  id: Schema.String,
  allowDowngrade: Schema.Boolean,
})
export type Request = typeof Request.Type
const State = Schema.Struct({
  activeVersion: Release,
  binary: Schema.String,
  dataDir: Schema.String,
  trial: Schema.NullOr(Request),
})
export type State = typeof State.Type
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(State))
const decodeRequest = Schema.decodeUnknownEffect(Schema.fromJsonString(Request))
export const runtimeDir = Effect.gen(function* () {
  const home = yield* Config.String('HOME')
  const root = yield* Config.String('BLOB_1_HOME').pipe(Config.withDefault(home + '/.blob-1'))
  const dir = (yield* Path.Path).resolve(root, 'runtime')
  yield* (yield* FileSystem.FileSystem).makeDirectory(dir + '/versions', {
    recursive: true,
    mode: 0o700,
  })
  return dir
})
export const write = Effect.fn('Launcher.write')(function* (
  file: string,
  value: State | Request | string,
) {
  const fs = yield* FileSystem.FileSystem
  yield* fs.writeFileString(file + '.tmp', yield* json(value), { mode: 0o600 })
  yield* fs.rename(file + '.tmp', file)
})
export const stateFile = (dir: string) => dir + '/service-state.json'
export const state = Effect.fn('Launcher.state')(function* (dir: string, dataDir: string) {
  const fs = yield* FileSystem.FileSystem
  if (!(yield* fs.exists(stateFile(dir))))
    return {
      activeVersion: version,
      binary: process.execPath,
      dataDir,
      trial: null,
    } satisfies State
  const saved = yield* decode(yield* fs.readFileString(stateFile(dir)))
  if (saved.dataDir !== dataDir)
    return yield* problem(
      'This launcher manages another data directory. Use a separate BLOB_1_HOME.',
    )
  return saved
})
export const readRequest = Effect.fn('Launcher.readRequest')(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  return yield* decodeRequest(yield* fs.readFileString(file))
})
export const binary = (dir: string, v: string) => dir + '/versions/' + v + '/blob-1'
export const pointLinks = Effect.fn('Launcher.links')(function* (dir: string, target: string) {
  const fs = yield* FileSystem.FileSystem
  const file = dir + '/launchers'
  const links = (yield* fs.exists(file)) ? (yield* fs.readFileString(file)).trim().split('\n') : []
  for (const link of links) {
    if (!link || !(yield* fs.exists(link)) || (yield* fs.lstat(link)).type !== 'SymbolicLink')
      continue
    const tmp = link + '.blob-update'
    yield* fs.remove(tmp, { force: true })
    yield* fs.symlink(target, tmp)
    yield* fs.rename(tmp, link)
  }
})
