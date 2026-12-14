import { BunStream } from '@effect/platform-bun'
import { SqliteClient } from '@effect/sql-sqlite-bun'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { Tar } from 'effect/encoding'
import { SqlClient } from 'effect/sql'
import * as NodeZlib from 'node:zlib'
import { safePath } from '../shared/archive.ts'
import { problem } from '../shared/services.ts'
import { checksum } from './snapshot.ts'
import { open } from './encryption.ts'

const manifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literals([1, 2]),
      databases: Schema.Array(
        Schema.Struct({ path: Schema.String, sha256: Schema.String, size: Schema.Int }),
      ),
    }),
  ),
)
const fileAllowed = (name: string) =>
  name === 'manifest.json' ||
  name === 'agent.db' ||
  name.startsWith('extensions/') ||
  name.startsWith('docs/images/')
const directoryAllowed = (relative: string) =>
  relative === 'extensions' || relative.startsWith('extensions/') || relative === 'docs/images'
const extract = Effect.fn('Backup.extract')(function* (
  directory: string,
  file: string,
  pass: string,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const compressed = yield* open(file, pass)
  const tar = compressed.pipe(
    BunStream.pipeThroughDuplex({
      evaluate: () => NodeZlib.createGunzip(),
      onError: () => problem('Invalid gzip stream'),
    }),
  )
  yield* tar.pipe(
    Stream.pipeThroughChannel(Tar.decode<Stream.Error<typeof tar>>()),
    Stream.runForEach(entry =>
      Effect.gen(function* () {
        const { path: name, type, mode } = entry.header
        const relative = type === 'Directory' ? name.replace(/\/$/, '') : name
        if (!safePath(relative) || relative.includes('\\'))
          return yield* problem('Unsafe backup path')
        const target = path.join(directory, relative)
        if (type === 'Directory' && directoryAllowed(relative)) {
          yield* fs.makeDirectory(target, { recursive: true, mode: 0o700 })
          return
        }
        if (type !== 'File' || !fileAllowed(name))
          return yield* problem('Unexpected backup entry ' + name)
        yield* fs.makeDirectory(path.dirname(target), { recursive: true, mode: 0o700 })
        yield* entry.body.pipe(
          Stream.run(
            fs.sink(target, {
              flag: 'wx',
              mode: name.startsWith('extensions/') ? mode & 0o777 : 0o600,
            }),
          ),
        )
      }),
    ),
  )
}, Effect.scoped)

const validate = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* sql<{ integrity_check: string }>`pragma integrity_check`
  if (row?.integrity_check !== 'ok') return yield* problem('Invalid database')
})
const replace = Effect.fn('Backup.replace')(function* (
  directory: string,
  temp: string,
  withExtensions: boolean,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dest = path.join(directory, 'agent.db')
  const install = fs.rename(path.join(temp, 'agent.db'), dest)
  for (const suffix of ['-wal', '-shm'])
    if (yield* fs.exists(dest + suffix))
      return yield* problem('Stop the server and checkpoint the database first')
  if (!withExtensions) return yield* install
  const swap = Effect.fn('Backup.swap')(function* (folder: string, next: typeof install) {
    const current = path.join(directory, folder)
    const previous = path.join(temp, 'previous-' + path.basename(folder))
    const staged = path.join(temp, folder)
    yield* fs.makeDirectory(path.dirname(current), { recursive: true, mode: 0o700 })
    yield* fs.makeDirectory(staged, { recursive: true, mode: 0o700 })
    const existing = yield* fs.exists(current)
    if (existing) yield* fs.rename(current, previous)
    yield* fs.rename(staged, current).pipe(
      Effect.andThen(
        next.pipe(Effect.onError(() => fs.rename(current, staged).pipe(Effect.orDie))),
      ),
      Effect.onError(() =>
        existing ? fs.rename(previous, current).pipe(Effect.orDie) : Effect.void,
      ),
    )
  })
  const images = yield* fs.exists(path.join(temp, 'docs/images'))
  yield* swap('extensions', images ? swap('docs/images', install) : install)
}, Effect.uninterruptible)
export const restore = Effect.fn('Backup.restore')(function* (
  directory: string,
  file: string,
  pass: string,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const temp = yield* fs.makeTempDirectoryScoped({ directory })
  yield* extract(temp, file, pass)
  const { version, databases } = yield* manifest(
    yield* fs.readFileString(path.join(temp, 'manifest.json')),
  )
  const [expected] = databases
  if (databases.length !== 1 || expected?.path !== 'agent.db')
    return yield* problem('Restore requires a single-core archive')
  const source = path.join(temp, 'agent.db')
  if (
    expected.size !== Number((yield* fs.stat(source)).size) ||
    expected.sha256 !== (yield* checksum(source))
  )
    return yield* problem('Backup checksum mismatch')
  yield* validate.pipe(Effect.provide(SqliteClient.layer({ filename: source, readonly: true })))
  yield* replace(directory, temp, version === 2)
  return version
}, Effect.scoped)
