import { BunStream } from '@effect/platform-bun'
import { BackupStore } from '@blob-1/storage/backup'
import { Cause, Effect, FileSystem, Path, type PlatformError, Redacted, Stream } from 'effect'
import { Tar } from 'effect/encoding'
import * as NodeZlib from 'node:zlib'
import { Vault } from '@blob-1/secrets/vault'
import { json } from '@blob-1/shared/encoding'
import { now, problem } from '@blob-1/shared'
import { version } from '@blob-1/shared/version'
import { seal } from './encryption.ts'

export const checksum = Effect.fn('Backup.checksum')(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  const hash = new Bun.CryptoHasher('sha256')
  yield* fs.stream(file).pipe(Stream.runForEach(chunk => Effect.sync(() => hash.update(chunk))))
  return hash.digest('hex')
})
const folderFiles = Effect.fn('Backup.folderFiles')(function* (
  directory: string,
  folderName: string,
  skipTopLevel: ReadonlySet<string> = new Set(),
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.join(directory, folderName)
  if (!(yield* fs.exists(root))) return Stream.empty
  const pending = [folderName]
  return Stream.fromEffectRepeat(
    Effect.gen(function* () {
      const folder = pending.pop()
      if (!folder) return yield* Cause.done()
      const entries: Tar.Entry<PlatformError.PlatformError>[] = [
        Tar.directory(folder, { mode: 0o700 }),
      ]
      for (const name of yield* fs.readDirectory(path.join(directory, folder))) {
        if (name === 'node_modules' || name === '.git') continue
        if (folder === folderName && skipTopLevel.has(name)) continue
        const relative = folder + '/' + name
        const file = path.join(directory, relative)
        const info = yield* fs.lstat(file)
        if (info.type === 'Directory') pending.push(relative)
        if (info.type === 'File')
          entries.push(
            Tar.fileStream(relative, Number(info.size), fs.stream(file), {
              mode: info.mode & 0o777,
            }),
          )
      }
      return entries
    }),
  ).pipe(Stream.flatMap(Stream.fromIterable))
})

export const snapshot = (directory: string) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const db = yield* BackupStore
      const { pass } = yield* (yield* Vault).unlocked
      const temp = yield* fs.makeTempDirectoryScoped()
      const file = (yield* Path.Path).join(temp, 'agent.db')
      yield* db.snapshot(file)
      const size = Number((yield* fs.stat(file)).size)
      const metadata = yield* json({
        version: 2,
        created_at: yield* now,
        app_version: version,
        databases: [{ path: 'agent.db', sha256: yield* checksum(file), size }],
      })
      const skipExtensions = new Set([
        '.sdk',
        ...(yield* db.builtinExtensionIds()).map(row => row.id),
      ])
      const entries = Stream.make(
        Tar.file('manifest.json', metadata, { mode: 0o600 }),
        Tar.fileStream('agent.db', size, fs.stream(file), { mode: 0o600 }),
      ).pipe(
        Stream.concat(yield* folderFiles(directory, 'extensions', skipExtensions)),
        Stream.concat(yield* folderFiles(directory, 'docs/images')),
        Stream.concat(yield* folderFiles(directory, 'docs/files')),
      )
      const encrypt = yield* seal(Redacted.value(pass))
      return entries.pipe(
        Stream.pipeThroughChannel(
          Tar.encode<Stream.Error<typeof entries>, unknown, Stream.Success<typeof entries>>(),
        ),
        BunStream.pipeThroughDuplex({
          evaluate: () => NodeZlib.createGzip(),
          readSize: 65536,
          onError: () => problem('Backup compression failed'),
        }),
        encrypt,
      )
    }),
  )

export const saveSnapshot = Effect.fn('Backup.saveSnapshot')(function* (
  directory: string,
  destination: string,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const parent = path.dirname(destination)
  yield* fs.makeDirectory(parent, { recursive: true })
  const temp = yield* fs.makeTempDirectoryScoped({ directory: parent })
  const file = path.join(temp, 'backup')
  yield* snapshot(directory).pipe(Stream.run(fs.sink(file, { mode: 0o600 })))
  yield* fs.rename(file, destination)
}, Effect.scoped)
