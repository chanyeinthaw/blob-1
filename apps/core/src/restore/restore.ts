import { Database as SqliteDatabase } from 'bun:sqlite'
import * as NodeNet from 'node:net'

import { BunServices } from '@effect/platform-bun'
import { Effect, FileSystem, Layer, Path, Predicate, Result, Schema } from 'effect'
import { Digest, SecureRandom } from 'effect/crypto'
import { Hex } from 'effect/encoding'

import {
  unpackTarGz,
  BackupManifest,
  sha256Hex,
  type BackupDatabaseManifest,
} from '../backup/archive.ts'
import type { AppKey, KeyRecord } from '../store/crypto.ts'
import { openArchive, verifyKeyRecord } from '../store/crypto.ts'

const SIDECAR_SUFFIXES = ['', '-wal', '-shm', '-journal'] as const
const textDecoder = new TextDecoder('utf-8', { fatal: true })
const ManifestJson = Schema.fromJsonString(BackupManifest)
const decodeManifest = Schema.decodeUnknownEffect(ManifestJson)

class RestoreError extends Schema.TaggedError<RestoreError, { readonly brand: unique symbol }>()(
  'RestoreError',
  { message: Schema.String },
) {}

export interface RestoreOptions {
  readonly dataDir: string
  readonly archivePath: string
  readonly appKey: AppKey
}

interface RestoreSummary {
  readonly databasePath: string
  readonly createdAt: number
  readonly databaseSha256: string
  readonly databaseBytes: number
}

interface MovedOriginal {
  readonly preserved: string
  readonly original: string
}

const causeMessage = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

const failure = (operation: string, cause: unknown) =>
  new RestoreError({ message: `${operation}: ${causeMessage(cause)}` })

const mapFailure = (operation: string) =>
  Effect.mapError((cause: unknown) => failure(operation, cause))

const tryRestore = <A>(operation: string, run: () => A) =>
  Effect.try({ try: run, catch: cause => failure(operation, cause) })

const reasonTag = (cause: unknown) =>
  Predicate.isObject(cause) &&
  'reason' in cause &&
  Predicate.isObject(cause.reason) &&
  '_tag' in cause.reason
    ? cause.reason._tag
    : undefined

const isNotFound = (cause: unknown) => reasonTag(cause) === 'NotFound'
const isAlreadyExists = (cause: unknown) => reasonTag(cause) === 'AlreadyExists'

const fsyncPath = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  yield* Effect.scoped(fs.open(path, { flag: 'r' }).pipe(Effect.flatMap(file => file.sync)))
})

const cleanupDir = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  yield* fs.remove(path, { recursive: true, force: true }).pipe(Effect.ignore)
})

const pathEntryExists = Effect.fn('Restore.pathEntryExists')(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  return yield* fs.lstat(path).pipe(
    Effect.as(true),
    Effect.catchIf(isNotFound, () => Effect.succeed(false)),
    mapFailure(`cannot inspect ${path}`),
  )
})

const makeOwnerOnlyDir = Effect.fn('Restore.makeOwnerOnlyDir')(function* (
  dataDir: string,
  prefix: string,
) {
  const fs = yield* FileSystem.FileSystem
  const pathService = yield* Path.Path
  const random = yield* SecureRandom.SecureRandom
  const suffix = Hex.encode(yield* random.randomBytes(4))
  const path = pathService.join(dataDir, `${prefix}${process.pid}-${suffix}`)
  yield* fs.makeDirectory(path, { mode: 0o700 })
  yield* fs.chmod(path, 0o700)
  return path
})

const validateDirectory = Effect.fn('Restore.validateDirectory')(function* (dataDir: string) {
  const fs = yield* FileSystem.FileSystem
  const metadata = yield* fs
    .stat(dataDir)
    .pipe(mapFailure(`cannot inspect data directory ${dataDir}`))
  if (metadata.type !== 'Directory') {
    return yield* new RestoreError({ message: `${dataDir} is not a directory` })
  }
})

const validateTargetFiles = Effect.fn('Restore.validateTargetFiles')(function* (
  databasePath: string,
) {
  const fs = yield* FileSystem.FileSystem
  for (const suffix of SIDECAR_SUFFIXES) {
    const path = `${databasePath}${suffix}`
    if (!(yield* pathEntryExists(path))) continue
    const metadata = yield* fs.lstat(path).pipe(mapFailure(`cannot inspect ${path}`))
    if (metadata.type === 'SymbolicLink') {
      return yield* new RestoreError({ message: `${path} is a symlink` })
    }
    if (metadata.type !== 'File') {
      return yield* new RestoreError({ message: `${path} is not a regular file` })
    }
  }
})

const liveLockPid = Effect.fn('Restore.liveLockPid')(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs.readFileString(path).pipe(Effect.orElseSucceed(() => undefined))
  if (text === undefined) return undefined
  const pid = Number(text.trim())
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined
  const live = yield* Effect.sync(() => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  })
  return live ? pid : undefined
})

const serveSocketLive = Effect.fn('Restore.serveSocketLive')(function* (socketPath: string) {
  const fs = yield* FileSystem.FileSystem
  if (!(yield* fs.exists(socketPath))) return false
  return yield* Effect.promise(
    () =>
      new Promise<boolean>(resolve => {
        let settled = false
        const socket = NodeNet.connect({ path: socketPath })
        const finish = (live: boolean) => {
          if (settled) return
          settled = true
          socket.destroy()
          resolve(live)
        }
        socket.once('connect', () => finish(true))
        socket.once('error', () => finish(false))
        socket.setTimeout(500, () => finish(false))
      }),
  )
})

const ensureServeStopped = Effect.fn('Restore.ensureServeStopped')(function* (dataDir: string) {
  const pathService = yield* Path.Path
  const lockPid = yield* liveLockPid(pathService.join(dataDir, '.lock'))
  if (lockPid !== undefined) {
    return yield* new RestoreError({
      message: `serve is running with pid ${lockPid}; stop it before restoring`,
    })
  }
  const socketPath = pathService.join(dataDir, '.serve.sock')
  if (yield* serveSocketLive(socketPath)) {
    return yield* new RestoreError({
      message: `serve is running at ${socketPath}; stop it before restoring`,
    })
  }
})

const acquireLock = Effect.fn('Restore.acquireLock')(function* (lockPath: string) {
  const fs = yield* FileSystem.FileSystem
  yield* fs.writeFileString(lockPath, `${process.pid}\n`, { flag: 'wx', mode: 0o600 }).pipe(
    Effect.mapError(cause =>
      isAlreadyExists(cause)
        ? new RestoreError({
            message: `another restore is already in progress (lock exists: ${lockPath})`,
          })
        : failure(`cannot create restore lock ${lockPath}`, cause),
    ),
  )
})

const releaseLock = Effect.fnUntraced(function* (lockPath: string) {
  const fs = yield* FileSystem.FileSystem
  yield* fs.remove(lockPath, { force: true }).pipe(Effect.ignore)
})

const openArchiveBytes = (appKey: AppKey, encrypted: Uint8Array) =>
  openArchive(appKey, encrypted).pipe(
    Effect.mapError(error => new RestoreError({ message: error.message })),
  )

const decodeDatabaseManifest = Effect.fn('Restore.decodeDatabaseManifest')(function* (
  manifestBytes: Uint8Array,
) {
  const manifestText = yield* tryRestore('backup manifest is not valid UTF-8', () =>
    textDecoder.decode(manifestBytes),
  )
  const manifest = yield* decodeManifest(manifestText).pipe(
    Effect.mapError(
      error => new RestoreError({ message: `backup manifest is invalid: ${error.message}` }),
    ),
  )
  if (manifest.version !== 1) {
    return yield* new RestoreError({
      message: `unsupported backup manifest version ${manifest.version}`,
    })
  }
  if (manifest.databases.length !== 1) {
    return yield* new RestoreError({
      message: 'backup manifest does not list exactly one core database',
    })
  }
  const databaseManifest = manifest.databases[0]
  if (databaseManifest === undefined || databaseManifest.path !== 'agent.db') {
    return yield* new RestoreError({ message: 'backup manifest has an invalid database path' })
  }
  if (!/^[0-9a-f]{64}$/u.test(databaseManifest.sha256)) {
    return yield* new RestoreError({ message: 'backup manifest has an invalid database sha256' })
  }
  return { manifest, databaseManifest }
})

const prepareArchive = Effect.fn('Restore.prepareArchive')(function* (
  appKey: AppKey,
  encrypted: Uint8Array,
) {
  const tarball = yield* openArchiveBytes(appKey, encrypted)
  const entries = yield* unpackTarGz(tarball).pipe(mapFailure('cannot read backup archive'))
  const files = new Map<string, Uint8Array>()
  for (const entry of entries) {
    if (entry.type === 'directory') continue
    if (files.has(entry.path)) {
      return yield* new RestoreError({ message: 'backup archive contains duplicate entries' })
    }
    files.set(entry.path, entry.contents)
  }

  const manifestBytes = files.get('manifest.json')
  if (manifestBytes === undefined) {
    return yield* new RestoreError({ message: 'backup archive is missing manifest.json' })
  }
  files.delete('manifest.json')
  if (files.size !== 1 || !files.has('agent.db')) {
    return yield* new RestoreError({
      message: 'backup archive does not contain exactly the single core agent.db',
    })
  }

  const decoded = yield* decodeDatabaseManifest(manifestBytes)
  const databaseManifest: BackupDatabaseManifest = decoded.databaseManifest
  const database = files.get('agent.db')
  if (database === undefined) {
    return yield* new RestoreError({ message: 'backup archive is missing agent.db' })
  }
  const databaseHash = yield* sha256Hex(database).pipe(mapFailure('cannot hash backup database'))
  if (database.length !== databaseManifest.size || databaseHash !== databaseManifest.sha256) {
    return yield* new RestoreError({ message: 'backup database failed integrity verification' })
  }
  return { manifest: decoded.manifest, database, databaseSha256: databaseManifest.sha256 }
})

const writeStagedDatabase = Effect.fn('Restore.writeStagedDatabase')(function* (
  path: string,
  contents: Uint8Array,
) {
  const fs = yield* FileSystem.FileSystem
  yield* Effect.gen(function* () {
    yield* fs.writeFile(path, contents, { flag: 'wx', mode: 0o600 })
    yield* fs.chmod(path, 0o600)
    yield* fsyncPath(path)
  }).pipe(mapFailure(`cannot write staged database ${path}`))
})

const verifyStagedDatabase = (path: string, appKey: AppKey) =>
  Effect.acquireUseRelease(
    tryRestore(
      `cannot open staged database ${path}`,
      () => new SqliteDatabase(path, { readonly: true, strict: true }),
    ),
    db =>
      Effect.gen(function* () {
        const integrity = yield* tryRestore('cannot check staged database integrity', () =>
          db.query<{ readonly integrity_check: string }, []>('PRAGMA integrity_check').all(),
        )
        if (!integrity.every(row => row.integrity_check === 'ok')) {
          return yield* new RestoreError({
            message: 'backup database failed PRAGMA integrity_check',
          })
        }
        const record = yield* tryRestore('cannot read backup app_key', () =>
          db.query<KeyRecord, []>('SELECT salt, canary FROM app_key WHERE id = 1').get(),
        )
        if (record === null || record === undefined) {
          return yield* new RestoreError({ message: 'backup database has no app_key record' })
        }
        yield* verifyKeyRecord(appKey, record).pipe(
          Effect.mapError(error =>
            error._tag === 'WrongAppKey'
              ? new RestoreError({ message: 'BLOB_1_APP_KEY does not match the backup database' })
              : new RestoreError({ message: 'cannot verify the backup database app key' }),
          ),
        )
      }),
    db => Effect.sync(() => db.close()).pipe(Effect.ignore),
  )

const rollbackOriginals = Effect.fn('Restore.rollbackOriginals')(function* (
  databasePath: string,
  moved: ReadonlyArray<MovedOriginal>,
  replacementAttempted: boolean,
) {
  const fs = yield* FileSystem.FileSystem
  const pathService = yield* Path.Path
  if (replacementAttempted) {
    for (const suffix of SIDECAR_SUFFIXES) {
      yield* fs.remove(`${databasePath}${suffix}`, { force: true })
    }
  }
  for (const move of moved.toReversed()) {
    if (!(yield* fs.exists(move.preserved))) continue
    yield* fs.remove(move.original, { force: true })
    yield* fs.rename(move.preserved, move.original)
  }
  yield* fsyncPath(pathService.dirname(databasePath))
})

const installStaged = Effect.fn('Restore.installStaged')(function* (
  dataDir: string,
  stagedPath: string,
) {
  const fs = yield* FileSystem.FileSystem
  const pathService = yield* Path.Path
  const databasePath = pathService.join(dataDir, 'agent.db')
  const originalsDir = yield* makeOwnerOnlyDir(dataDir, '.restore-orig-')
  const moved: Array<MovedOriginal> = []
  let replacementAttempted = false

  const attempt = Effect.gen(function* () {
    yield* fsyncPath(pathService.dirname(stagedPath))
    for (const suffix of SIDECAR_SUFFIXES) {
      const original = `${databasePath}${suffix}`
      if (!(yield* fs.exists(original))) continue
      const preserved = pathService.join(originalsDir, `agent.db${suffix}`)
      yield* fs.rename(original, preserved)
      moved.push({ preserved, original })
    }
    yield* fsyncPath(dataDir)

    replacementAttempted = true
    yield* fs.rename(stagedPath, databasePath)
    yield* fsyncPath(dataDir)
  })

  const outcome = yield* attempt.pipe(Effect.result)
  if (Result.isSuccess(outcome)) {
    yield* fs.remove(originalsDir, { recursive: true, force: true }).pipe(Effect.ignore)
    return
  }

  const rollback = yield* rollbackOriginals(databasePath, moved, replacementAttempted).pipe(
    Effect.result,
  )
  if (Result.isFailure(rollback)) {
    return yield* new RestoreError({
      message:
        `cannot install restored database: ${causeMessage(outcome.failure)}; ` +
        `rollback also failed: ${causeMessage(rollback.failure)}; originals preserved at ${originalsDir}`,
    })
  }
  yield* fs.remove(originalsDir, { recursive: true, force: true }).pipe(Effect.ignore)
  return yield* failure('cannot install restored database', outcome.failure)
})

export const restoreBackup = Effect.fn('Restore.backup')(
  function* (options: RestoreOptions) {
    const fs = yield* FileSystem.FileSystem
    const pathService = yield* Path.Path
    const dataDir = options.dataDir
    const databasePath = pathService.join(dataDir, 'agent.db')
    yield* validateDirectory(dataDir)
    yield* ensureServeStopped(dataDir)
    const encrypted = yield* fs
      .readFile(options.archivePath)
      .pipe(mapFailure(`cannot read backup archive ${options.archivePath}`))
    const prepared = yield* prepareArchive(options.appKey, encrypted)

    return yield* Effect.acquireUseRelease(
      makeOwnerOnlyDir(dataDir, '.restore-staging-').pipe(
        mapFailure(`cannot create restore staging in ${dataDir}`),
      ),
      staging =>
        Effect.gen(function* () {
          const stagedPath = pathService.join(staging, 'agent.db')
          yield* writeStagedDatabase(stagedPath, prepared.database)
          yield* verifyStagedDatabase(stagedPath, options.appKey)
          yield* fsyncPath(stagedPath).pipe(mapFailure(`cannot fsync ${stagedPath}`))

          const lockPath = pathService.join(dataDir, '.restore.lock')
          yield* Effect.acquireUseRelease(
            acquireLock(lockPath),
            () =>
              Effect.gen(function* () {
                yield* ensureServeStopped(dataDir)
                yield* validateTargetFiles(databasePath)
                yield* installStaged(dataDir, stagedPath)
              }),
            () => releaseLock(lockPath),
          )

          return {
            databasePath,
            createdAt: prepared.manifest.created_at,
            databaseSha256: prepared.databaseSha256,
            databaseBytes: prepared.database.length,
          } satisfies RestoreSummary
        }),
      cleanupDir,
    )
  },
  Effect.provide(
    Layer.mergeAll(BunServices.layer, SecureRandom.layerWebCrypto, Digest.layerWebCrypto),
  ),
)
