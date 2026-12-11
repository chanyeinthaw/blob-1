import { Database as SqliteDatabase } from 'bun:sqlite'
import { BunServices } from '@effect/platform-bun'
import { Clock, DateTime, Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { Digest, SecureRandom } from 'effect/crypto'
import { Hex } from 'effect/encoding'

import type { AppKey } from '../store/crypto.ts'
import { sealArchive } from '../store/crypto.ts'
import { packTarGz, sha256Hex, BackupManifest } from './archive.ts'

const APP_VERSION = '0.0.0'
const encodeManifestText = Schema.encodeEffect(Schema.fromJsonString(BackupManifest))

class BackupError extends Schema.TaggedError<BackupError, { readonly brand: unique symbol }>()(
  'BackupError',
  { message: Schema.String },
) {}

export interface CreateBackupOptions {
  readonly dataDir: string
  readonly destinationDir: string
  readonly appKey: AppKey
}

interface CreatedBackup {
  readonly path: string
  readonly bytes: number
  readonly createdAt: number
  readonly sha256: string
}

const causeMessage = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

const failure = (operation: string, cause: unknown) =>
  new BackupError({ message: `${operation}: ${causeMessage(cause)}` })

const mapFailure = (operation: string) =>
  Effect.mapError((cause: unknown) => failure(operation, cause))

const tryBackup = <A>(operation: string, run: () => A) =>
  Effect.try({ try: run, catch: cause => failure(operation, cause) })

const sqlitePath = (path: string) => path.replaceAll("'", "''")

const fsyncPath = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  yield* Effect.scoped(fs.open(path, { flag: 'r' }).pipe(Effect.flatMap(file => file.sync)))
})

const cleanupDir = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  yield* fs.remove(path, { recursive: true, force: true }).pipe(Effect.ignore)
})

const snapshotDatabase = Effect.fnUntraced(function* (source: string, destination: string) {
  const fs = yield* FileSystem.FileSystem
  yield* tryBackup(`cannot snapshot ${source}`, () => {
    const db = new SqliteDatabase(source, { strict: true })
    try {
      db.run('PRAGMA busy_timeout = 5000')
      db.run(`VACUUM INTO '${sqlitePath(destination)}'`)
    } finally {
      db.close()
    }
  })
  yield* fs.chmod(destination, 0o600).pipe(mapFailure(`cannot protect ${destination}`))
  yield* fsyncPath(destination).pipe(mapFailure(`cannot fsync ${destination}`))
})

const pad = (value: number, width = 2) => String(value).padStart(width, '0')

const timestamp = (createdAt: number) => {
  const parts = DateTime.toPartsUtc(DateTime.makeUnsafe(createdAt * 1000))
  return (
    `${pad(parts.year, 4)}${pad(parts.month)}${pad(parts.day)}` +
    `T${pad(parts.hour)}${pad(parts.minute)}${pad(parts.second)}Z`
  )
}

const writeOwnerOnly = Effect.fnUntraced(function* (path: string, bytes: Uint8Array) {
  const fs = yield* FileSystem.FileSystem
  const pathService = yield* Path.Path
  yield* fs.writeFile(path, bytes, { flag: 'wx', mode: 0o600 })
  yield* fs.chmod(path, 0o600)
  yield* fsyncPath(path)
  yield* fsyncPath(pathService.dirname(path))
})

export const createBackup = Effect.fn('Backup.create')(
  function* (options: CreateBackupOptions) {
    const fs = yield* FileSystem.FileSystem
    const pathService = yield* Path.Path
    const random = yield* SecureRandom.SecureRandom
    const databasePath = pathService.join(options.dataDir, 'agent.db')
    return yield* Effect.acquireUseRelease(
      Effect.gen(function* () {
        const path = yield* fs.makeTempDirectory({ prefix: 'blob-1-backup-src-' })
        yield* fs.chmod(path, 0o700)
        return path
      }).pipe(mapFailure('cannot create backup staging')),
      staging =>
        Effect.gen(function* () {
          const snapshotPath = pathService.join(staging, 'agent.db')
          yield* snapshotDatabase(databasePath, snapshotPath)
          const snapshot = yield* fs
            .readFile(snapshotPath)
            .pipe(mapFailure(`cannot read ${snapshotPath}`))
          const createdAt = Math.floor((yield* Clock.currentTimeMillis) / 1000)
          const snapshotHash = yield* sha256Hex(snapshot).pipe(
            mapFailure(`cannot hash ${snapshotPath}`),
          )
          const manifest: BackupManifest = {
            version: 1,
            created_at: createdAt,
            app_version: APP_VERSION,
            databases: [
              {
                path: 'agent.db',
                sha256: snapshotHash,
                size: snapshot.length,
              },
            ],
          }
          const manifestText = yield* encodeManifestText(manifest).pipe(
            Effect.mapError(error => new BackupError({ message: error.message })),
          )
          const manifestBytes = new TextEncoder().encode(manifestText)
          const tarball = yield* packTarGz([
            { path: 'manifest.json', contents: manifestBytes, mtime: createdAt },
            { path: 'agent.db', contents: snapshot, mtime: createdAt },
          ]).pipe(mapFailure('cannot pack backup archive'))
          const encrypted = yield* sealArchive(options.appKey, tarball).pipe(
            Effect.mapError(error => new BackupError({ message: error.message })),
          )
          yield* fs
            .makeDirectory(options.destinationDir, { recursive: true, mode: 0o700 })
            .pipe(mapFailure(`cannot create ${options.destinationDir}`))
          const suffix = Hex.encode(yield* random.randomBytes(4))
          const name = `blob-1-backup-${timestamp(createdAt)}-${suffix}.tar.gz.enc`
          const path = pathService.join(options.destinationDir, name)
          yield* writeOwnerOnly(path, encrypted).pipe(mapFailure(`cannot write ${path}`))
          const encryptedHash = yield* sha256Hex(encrypted).pipe(mapFailure(`cannot hash ${path}`))
          return {
            path,
            bytes: encrypted.length,
            createdAt,
            sha256: encryptedHash,
          } satisfies CreatedBackup
        }),
      cleanupDir,
    )
  },
  Effect.provide(
    Layer.mergeAll(BunServices.layer, SecureRandom.layerWebCrypto, Digest.layerWebCrypto),
  ),
)
