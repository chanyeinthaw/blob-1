import { Database as SqliteDatabase } from 'bun:sqlite'
import * as NodeNet from 'node:net'

import { BunServices } from '@effect/platform-bun'
import { Effect, FileSystem, Layer, Path, Predicate, Result, Schema } from 'effect'
import { SecureRandom } from 'effect/crypto'
import { Hex } from 'effect/encoding'

import type { AppKey, DerivedKey, KeyRecord } from '../store/crypto.ts'
import { createKeyRecord, deriveKey, seal, unseal, verifyKeyRecord } from '../store/crypto.ts'

const SEALED_PREFIX = 'enc:v1:'
const SIDECAR_SUFFIXES = ['', '-wal', '-shm', '-journal'] as const

const sealedColumns = [
  ['providers', 'api_key'],
  ['secrets', 'value'],
  ['secret_shares', 'value'],
  ['secret_shares', 'token'],
  ['plugin_secrets', 'value'],
  ['mcp_tokens', 'credentials'],
  ['mcp_tokens', 'registration'],
  ['mcp_oauth_states', 'state'],
  ['mcp_servers', 'env'],
  ['mcp_servers', 'headers'],
] as const

class RekeyError extends Schema.TaggedError<RekeyError, { readonly brand: unique symbol }>()(
  'RekeyError',
  { message: Schema.String },
) {}

export interface RekeyOptions {
  readonly dataDir: string
  readonly currentKey: AppKey
  readonly newKey: AppKey
}

interface ExistsRow {
  readonly present: number
}

interface TableInfoRow {
  readonly name: string
}

interface SealedRow {
  readonly rowid: number
  readonly value: string
}

interface Replacement extends SealedRow {
  readonly table: string
  readonly column: string
  readonly replacement: string
}

const causeMessage = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

const reasonTag = (cause: unknown) =>
  Predicate.isObject(cause) &&
  'reason' in cause &&
  Predicate.isObject(cause.reason) &&
  '_tag' in cause.reason
    ? cause.reason._tag
    : undefined

const isNotFound = (cause: unknown) => reasonTag(cause) === 'NotFound'
const isAlreadyExists = (cause: unknown) => reasonTag(cause) === 'AlreadyExists'

const mapFailure = (operation: string) =>
  Effect.mapError((cause: unknown) => failure(operation, cause))

const failure = (operation: string, cause: unknown) =>
  new RekeyError({ message: `${operation}: ${causeMessage(cause)}` })

const tryRekey = <A>(operation: string, run: () => A) =>
  Effect.try({ try: run, catch: cause => failure(operation, cause) })

const cryptoFailure = (operation: string) => (error: { readonly message: string }) =>
  new RekeyError({ message: `${operation}: ${error.message}` })

const wrongKeyMessage = 'current BLOB_1_APP_KEY does not match this database'

const mapKeyVerificationError = Effect.mapError((error: { readonly _tag: string }) =>
  error._tag === 'WrongAppKey'
    ? new RekeyError({ message: wrongKeyMessage })
    : new RekeyError({ message: 'cannot verify the current app key' }),
)

const sqlitePath = (path: string) => path.replaceAll("'", "''")

const fsyncPath = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  yield* Effect.scoped(fs.open(path, { flag: 'r' }).pipe(Effect.flatMap(file => file.sync)))
})

const pathEntryExists = Effect.fn('Rekey.pathEntryExists')(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  return yield* fs.lstat(path).pipe(
    Effect.as(true),
    Effect.catchIf(isNotFound, () => Effect.succeed(false)),
    mapFailure(`cannot inspect ${path}`),
  )
})

const makeOwnerOnlyDir = Effect.fn('Rekey.makeOwnerOnlyDir')(function* (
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

const validateDirectory = Effect.fn('Rekey.validateDirectory')(function* (dataDir: string) {
  const fs = yield* FileSystem.FileSystem
  const metadata = yield* fs
    .stat(dataDir)
    .pipe(mapFailure(`cannot inspect data directory ${dataDir}`))
  if (metadata.type !== 'Directory') {
    return yield* new RekeyError({ message: `${dataDir} is not a directory` })
  }
})

const validateTargetFiles = Effect.fn('Rekey.validateTargetFiles')(function* (
  databasePath: string,
) {
  const fs = yield* FileSystem.FileSystem
  if (!(yield* pathEntryExists(databasePath))) {
    return yield* new RekeyError({ message: `agent database does not exist: ${databasePath}` })
  }
  for (const suffix of SIDECAR_SUFFIXES) {
    const path = `${databasePath}${suffix}`
    if (!(yield* pathEntryExists(path))) continue
    const metadata = yield* fs.lstat(path).pipe(mapFailure(`cannot inspect ${path}`))
    if (metadata.type === 'SymbolicLink') {
      return yield* new RekeyError({ message: `${path} is a symlink` })
    }
    if (metadata.type !== 'File') {
      return yield* new RekeyError({ message: `${path} is not a regular file` })
    }
  }
})

const serveSocketLive = Effect.fn('Rekey.serveSocketLive')(function* (socketPath: string) {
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

const acquireLock = Effect.fn('Rekey.acquireLock')(function* (lockPath: string) {
  const fs = yield* FileSystem.FileSystem
  yield* fs
    .writeFileString(
      lockPath,
      `${process.pid}
`,
      { flag: 'wx', mode: 0o600 },
    )
    .pipe(
      Effect.mapError(cause =>
        isAlreadyExists(cause)
          ? new RekeyError({
              message: `another rekey is already in progress (lock exists: ${lockPath})`,
            })
          : failure(`cannot create rekey lock ${lockPath}`, cause),
      ),
    )
})

const releaseLock = Effect.fnUntraced(function* (lockPath: string) {
  const fs = yield* FileSystem.FileSystem
  yield* fs.remove(lockPath, { force: true }).pipe(Effect.ignore)
})

const cleanupDir = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  yield* fs.remove(path, { recursive: true, force: true }).pipe(Effect.ignore)
})

const snapshotDatabase = Effect.fn('Rekey.snapshotDatabase')(function* (
  source: string,
  destination: string,
) {
  const fs = yield* FileSystem.FileSystem
  yield* tryRekey(`cannot snapshot ${source}`, () => {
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

const tableExistsSync = (db: SqliteDatabase, table: string) =>
  db
    .query<ExistsRow, [string]>(
      "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?) AS present",
    )
    .get(table)?.present === 1

const columnExistsSync = (db: SqliteDatabase, table: string, column: string) => {
  if (!tableExistsSync(db, table)) return false
  return db
    .query<TableInfoRow, []>(`PRAGMA table_info(${table})`)
    .all()
    .some(info => info.name === column)
}

const sealedValuesSync = (db: SqliteDatabase, table: string, column: string) => {
  if (!columnExistsSync(db, table, column)) return []
  const emptyMapFilter = table === 'mcp_servers' && (column === 'env' || column === 'headers')
  return db
    .query<SealedRow, []>(
      `SELECT rowid, ${column} AS value FROM ${table} WHERE ${column} IS NOT NULL${emptyMapFilter ? ` AND ${column} != '{}'` : ''}`,
    )
    .all()
}

const readKeyRecordSync = (db: SqliteDatabase) =>
  db.query<KeyRecord, []>('SELECT salt, canary FROM app_key WHERE id = 1').get() ?? undefined

const rekeyValue = Effect.fn('Rekey.value')(function* (
  oldKey: DerivedKey,
  newKey: DerivedKey,
  stored: string,
) {
  const plaintext = stored.startsWith(SEALED_PREFIX) ? yield* unseal(oldKey, stored) : stored
  return yield* seal(newKey, plaintext)
})

const collectReplacements = Effect.fn('Rekey.collectReplacements')(function* (
  db: SqliteDatabase,
  oldKey: DerivedKey,
  newKey: DerivedKey,
) {
  const replacements: Array<Replacement> = []
  for (const [table, column] of sealedColumns) {
    const rows = yield* tryRekey(`cannot read ${table}.${column}`, () =>
      sealedValuesSync(db, table, column),
    )
    for (const row of rows) {
      const replacement = yield* rekeyValue(oldKey, newKey, row.value).pipe(
        Effect.mapError(cryptoFailure(`cannot rekey ${table}.${column} at rowid ${row.rowid}`)),
      )
      replacements.push({ ...row, table, column, replacement })
    }
  }
  return replacements
})

const writeReplacementsSync = (
  db: SqliteDatabase,
  replacements: ReadonlyArray<Replacement>,
  record: KeyRecord,
) =>
  db
    .transaction(() => {
      for (const row of replacements) {
        db.run(`UPDATE ${row.table} SET ${row.column} = ? WHERE rowid = ?`, [
          row.replacement,
          row.rowid,
        ])
      }
      db.run(
        `INSERT INTO app_key (id, salt, canary) VALUES (1, ?1, ?2)
         ON CONFLICT (id) DO UPDATE SET salt = excluded.salt, canary = excluded.canary`,
        [record.salt, record.canary],
      )
      if (tableExistsSync(db, 'secret_scrub')) {
        db.run('DELETE FROM secret_scrub', [])
      }
    })
    .immediate()

const verifyValues = Effect.fn('Rekey.verifyValues')(function* (
  db: SqliteDatabase,
  key: DerivedKey,
) {
  for (const [table, column] of sealedColumns) {
    const rows = yield* tryRekey(`cannot verify ${table}.${column}`, () =>
      sealedValuesSync(db, table, column),
    )
    for (const row of rows) {
      yield* unseal(key, row.value).pipe(
        Effect.mapError(
          cryptoFailure(`verification failed for ${table}.${column} at rowid ${row.rowid}`),
        ),
      )
    }
  }
})

const rekeyStagedFile = Effect.fn('Rekey.stagedFile')(function* (
  path: string,
  currentKey: AppKey,
  newKey: AppKey,
) {
  return yield* Effect.acquireUseRelease(
    tryRekey(
      `cannot open staged database ${path}`,
      () => new SqliteDatabase(path, { strict: true }),
    ),
    db =>
      Effect.gen(function* () {
        yield* tryRekey('cannot configure staged database', () => {
          db.run('PRAGMA busy_timeout = 5000')
          db.run('PRAGMA secure_delete = ON')
        })
        const keyRecord = yield* tryRekey('cannot read app_key', () => readKeyRecordSync(db))
        if (keyRecord === undefined) {
          return yield* new RekeyError({
            message: 'database has no app_key record; run web setup before rekeying',
          })
        }
        const oldDerived = yield* verifyKeyRecord(currentKey, keyRecord).pipe(
          mapKeyVerificationError,
        )
        const newRecord = yield* createKeyRecord(newKey).pipe(
          Effect.mapError(cryptoFailure('cannot create the new app key record')),
        )
        const newDerived = yield* deriveKey(newKey, newRecord.salt).pipe(
          Effect.mapError(cryptoFailure('cannot derive the new app key')),
        )
        const replacements = yield* collectReplacements(db, oldDerived, newDerived)
        yield* tryRekey('cannot write rekeyed database', () =>
          writeReplacementsSync(db, replacements, newRecord),
        )
        yield* tryRekey('cannot vacuum rekeyed database', () => db.run('VACUUM'))

        const persistedRecord = yield* tryRekey('cannot read rotated app_key', () =>
          readKeyRecordSync(db),
        )
        if (persistedRecord === undefined) {
          return yield* new RekeyError({ message: 'rotated app_key record is missing' })
        }
        const verifiedKey = yield* verifyKeyRecord(newKey, persistedRecord).pipe(
          Effect.mapError(cryptoFailure('the rotated app key does not match its persisted canary')),
        )
        yield* verifyValues(db, verifiedKey)
        return replacements.length
      }),
    db => Effect.sync(() => db.close()).pipe(Effect.ignore),
  )
})

interface MovedOriginal {
  readonly preserved: string
  readonly original: string
}

interface MovedOriginal {
  readonly preserved: string
  readonly original: string
}

const rollbackOriginals = Effect.fn('Rekey.rollbackOriginals')(function* (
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

const installStaged = Effect.fn('Rekey.installStaged')(function* (
  dataDir: string,
  stagedPath: string,
) {
  const fs = yield* FileSystem.FileSystem
  const pathService = yield* Path.Path
  const databasePath = pathService.join(dataDir, 'agent.db')
  const originalsDir = yield* makeOwnerOnlyDir(dataDir, '.rekey-orig-')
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
    return yield* new RekeyError({
      message:
        `cannot install rekeyed database: ${causeMessage(outcome.failure)}; ` +
        `rollback also failed: ${causeMessage(rollback.failure)}; originals preserved at ${originalsDir}`,
    })
  }
  yield* fs.remove(originalsDir, { recursive: true, force: true }).pipe(Effect.ignore)
  return yield* failure('cannot install rekeyed database', outcome.failure)
})

const liveLockPid = Effect.fn('Rekey.liveLockPid')(function* (path: string) {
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

export const rekeyDatabase = Effect.fn('Rekey.database')(
  function* (options: RekeyOptions) {
    if (options.currentKey === options.newKey) {
      return yield* new RekeyError({
        message: 'new BLOB_1_APP_KEY must differ from current BLOB_1_APP_KEY',
      })
    }

    const pathService = yield* Path.Path
    const dataDir = options.dataDir
    const databasePath = pathService.join(dataDir, 'agent.db')
    const lockPath = pathService.join(dataDir, '.rekey.lock')
    yield* validateDirectory(dataDir)
    return yield* Effect.acquireUseRelease(
      acquireLock(lockPath),
      () =>
        Effect.gen(function* () {
          const lockPid = yield* liveLockPid(pathService.join(dataDir, '.lock'))
          if (lockPid !== undefined) {
            return yield* new RekeyError({
              message: `serve is running with pid ${lockPid}; stop it before rekeying`,
            })
          }
          const socketPath = pathService.join(dataDir, '.serve.sock')
          if (yield* serveSocketLive(socketPath)) {
            return yield* new RekeyError({
              message: `serve is running at ${socketPath}; stop it before rekeying`,
            })
          }
          yield* validateTargetFiles(databasePath)

          return yield* Effect.acquireUseRelease(
            makeOwnerOnlyDir(dataDir, '.rekey-staging-').pipe(
              mapFailure(`cannot create rekey staging in ${dataDir}`),
            ),
            staging =>
              Effect.gen(function* () {
                const stagedPath = pathService.join(staging, 'agent.db')
                yield* snapshotDatabase(databasePath, stagedPath)
                const reencryptedValues = yield* rekeyStagedFile(
                  stagedPath,
                  options.currentKey,
                  options.newKey,
                )
                yield* fsyncPath(stagedPath).pipe(mapFailure(`cannot fsync ${stagedPath}`))
                yield* installStaged(dataDir, stagedPath)
                return { databasePath, reencryptedValues }
              }),
            cleanupDir,
          )
        }),
      () => releaseLock(lockPath),
    )
  },
  Effect.provide(Layer.mergeAll(BunServices.layer, SecureRandom.layerWebCrypto)),
)
