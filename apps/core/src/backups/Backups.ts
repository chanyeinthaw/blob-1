import type { BackupEntry, BackupState } from '@blob-1/contracts'
import { Clock, Context, Effect, Layer, Path, Ref, Result, Schedule, Schema } from 'effect'
import { FileSystem } from 'effect'
import { SqlClient, SqlError } from 'effect/sql'

import { createBackup } from '../backup/create.ts'
import type { AppKey } from '../store/crypto.ts'
import { Sealer } from '../store/Sealer.ts'
import { normalizePrefix, openS3Client, type S3Object } from './s3.ts'

export class BackupError extends Schema.TaggedError<
  BackupError,
  { readonly brand: unique symbol }
>()('BackupError', { message: Schema.String }) {}

export interface BackupSaveInput {
  readonly enabled: boolean
  readonly endpoint: string
  readonly region: string
  readonly bucket: string
  readonly prefix: string
  readonly accessKeyId: string
  readonly secretAccessKey?: string | null | undefined
  readonly pathStyle: boolean
  readonly every: number
  readonly keep: number
}

export interface StoredBackupConfig {
  readonly enabled: boolean
  readonly endpoint: string
  readonly region: string
  readonly bucket: string
  readonly prefix: string
  readonly accessKeyId: string
  readonly secretAccessKey: string
  readonly pathStyle: boolean
  readonly every: number
  readonly keep: number
}

export interface BackupsService {
  readonly state: Effect.Effect<BackupState, BackupError>
  readonly save: (input: BackupSaveInput) => Effect.Effect<BackupState, BackupError>
  readonly clear: Effect.Effect<BackupState, BackupError>
  readonly test: Effect.Effect<void, BackupError>
  readonly run: Effect.Effect<BackupState, BackupError>
  readonly list: Effect.Effect<ReadonlyArray<BackupEntry>, BackupError>
}

export class Backups extends Context.Service<Backups, BackupsService>()(
  '@blob-1/core/backups/Backups',
) {
  static readonly layer = (options: { readonly dataDir: string; readonly appKey: AppKey }) =>
    Layer.effect(Backups, makeBackups(options))
}

interface ConfigRow {
  readonly enabled: number
  readonly endpoint: string
  readonly region: string
  readonly bucket: string
  readonly prefix: string
  readonly access_key_id: string
  readonly secret_access_key: string
  readonly path_style: number
  readonly every: number
  readonly keep: number
  readonly last_backup_at: number | null
  readonly last_backup_key: string | null
  readonly last_backup_size: number | null
  readonly last_error: string | null
}

const error = (message: string) => new BackupError({ message })

const sqlError = (cause: SqlError.SqlError) => {
  const inner = cause.reason.cause
  return error(
    inner instanceof Error ? inner.message : inner === undefined ? cause.message : String(inner),
  )
}

const sqlite = <A>(query: Effect.Effect<A, SqlError.SqlError>) =>
  query.pipe(Effect.mapError(sqlError))

const nowSeconds = Clock.currentTimeMillis.pipe(Effect.map(ms => Math.floor(ms / 1000)))

const trimSlashes = (value: string) => value.replace(/^\/+|\/+$/gu, '')

const validateEndpoint = (raw: string) => {
  try {
    const endpoint = new URL(raw)
    return (
      (endpoint.protocol === 'http:' || endpoint.protocol === 'https:') &&
      endpoint.host !== '' &&
      endpoint.username === '' &&
      endpoint.password === '' &&
      endpoint.search === '' &&
      endpoint.hash === ''
    )
  } catch {
    return false
  }
}

const backupKeyTimestamp = (key: string) => {
  const name = key.split('/').at(-1) ?? key
  if (!name.startsWith('blob-1-backup-') || !name.endsWith('.tar.gz.enc')) return undefined
  const stamp = name.slice('blob-1-backup-'.length, -'.tar.gz.enc'.length)
  if (!/^\d{8}T\d{6}Z$/u.test(stamp) && !/^\d{8}T\d{6}Z-[0-9a-f]{8}$/u.test(stamp)) {
    return undefined
  }
  return stamp.slice(0, 16)
}

const isBackupKey = (key: string) => backupKeyTimestamp(key) !== undefined

const isScopedBackup = (key: string, scope: string) =>
  key.startsWith(scope) &&
  !key.slice(scope.length).includes('/') &&
  isBackupKey(key.slice(scope.length))

const backupOrder = (a: S3Object, b: S3Object, preferKey?: string) => {
  const at = backupKeyTimestamp(a.key) ?? ''
  const bt = backupKeyTimestamp(b.key) ?? ''
  if (at !== bt) return bt < at ? -1 : 1
  if (preferKey !== undefined && (a.key === preferKey) !== (b.key === preferKey)) {
    return a.key === preferKey ? -1 : 1
  }
  const am = a.lastModified ?? ''
  const bm = b.lastModified ?? ''
  if (am !== bm) return bm < am ? -1 : 1
  return b.key < a.key ? -1 : b.key === a.key ? 0 : 1
}

const backupsToDelete = (
  objects: ReadonlyArray<S3Object>,
  keep: number,
  scope: string,
  currentKey?: string,
) =>
  objects
    .filter(object => isScopedBackup(object.key, scope))
    .toSorted((a, b) => backupOrder(a, b, currentKey))
    .slice(keep)
    .map(object => object.key)

const makeBackups = Effect.fn('Backups.make')(function* (options: {
  readonly dataDir: string
  readonly appKey: AppKey
}) {
  const sql = yield* SqlClient.SqlClient
  const sealer = yield* Sealer
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const running = yield* Ref.make(false)

  const row = Effect.fn('Backups.row')(function* () {
    const rows = yield* sqlite(sql<ConfigRow>`
      SELECT enabled, endpoint, region, bucket, prefix, access_key_id, secret_access_key,
        path_style, every, keep, last_backup_at, last_backup_key, last_backup_size, last_error
      FROM backup_config WHERE id = 1
    `)
    return rows[0]
  })

  const config = Effect.fn('Backups.config')(function* () {
    const current = yield* row()
    if (current === undefined) return undefined
    const secret = yield* sealer
      .unseal(current.secret_access_key)
      .pipe(Effect.mapError(cause => error(cause.message)))
    return {
      enabled: current.enabled === 1,
      endpoint: current.endpoint,
      region: current.region,
      bucket: current.bucket,
      prefix: current.prefix,
      accessKeyId: current.access_key_id,
      secretAccessKey: secret,
      pathStyle: current.path_style === 1,
      every: current.every,
      keep: current.keep,
    } satisfies StoredBackupConfig
  })

  const client = Effect.fn('Backups.client')(function* () {
    const stored = yield* config()
    if (stored === undefined) return yield* error('backup is not configured')
    const s3 = yield* openS3Client(stored).pipe(Effect.mapError(cause => error(cause.message)))
    return { config: stored, s3 }
  })

  const state = Effect.fn('Backups.state')(function* () {
    const current = yield* row()
    const isRunning = yield* Ref.get(running)
    const now = Math.floor((yield* Clock.currentTimeMillis) / 1000)
    const nextBackupAt =
      current !== undefined && current.enabled === 1
        ? current.last_backup_at === null
          ? now
          : current.last_backup_at + current.every
        : null
    return {
      config:
        current === undefined
          ? null
          : {
              enabled: current.enabled === 1,
              endpoint: current.endpoint,
              region: current.region,
              bucket: current.bucket,
              prefix: current.prefix,
              accessKeyId: current.access_key_id,
              hasSecretKey: current.secret_access_key !== '',
              pathStyle: current.path_style === 1,
              every: current.every,
              keep: current.keep,
            },
      lastBackupAt: current?.last_backup_at ?? null,
      lastBackupKey: current?.last_backup_key ?? null,
      lastBackupSize: current?.last_backup_size ?? null,
      lastError: current?.last_error ?? null,
      nextBackupAt,
      running: isRunning,
    }
  })

  const sameDestination = (stored: StoredBackupConfig) =>
    sql<{ readonly id: number }>`
      SELECT id FROM backup_config
      WHERE id = 1 AND endpoint = ${stored.endpoint} AND region = ${stored.region}
        AND bucket = ${stored.bucket} AND trim(prefix, '/') = ${trimSlashes(stored.prefix)}
        AND path_style = ${stored.pathStyle ? 1 : 0}
    `.pipe(
      Effect.map(rows => rows.length > 0),
      Effect.mapError(sqlError),
    )

  const save = Effect.fn('Backups.save')(function* (input: BackupSaveInput) {
    const endpoint = input.endpoint.trim()
    const region = input.region.trim()
    const bucket = input.bucket.trim()
    const accessKeyId = input.accessKeyId.trim()
    const prefix = trimSlashes(input.prefix.trim())
    if (region === '') return yield* error('Region is required')
    if (bucket === '') return yield* error('Bucket is required')
    if (accessKeyId === '') return yield* error('Access key ID is required')
    if (!Number.isSafeInteger(input.every) || input.every < 3600) {
      return yield* error('Backup interval must be at least 1 hour')
    }
    if (!Number.isSafeInteger(input.keep) || input.keep < 0 || input.keep > 10_000) {
      return yield* error('Backup retention must be at most 10000')
    }
    if (!validateEndpoint(endpoint)) {
      return yield* error('S3 endpoint must be a bare http(s)://host[:port][/path] URL')
    }
    const existing = yield* config()
    const given = input.secretAccessKey?.trim()
    const secretAccessKey =
      given !== undefined && given !== '' ? given : (existing?.secretAccessKey ?? '')
    if (secretAccessKey === '') return yield* error('Secret access key is required')
    const next: StoredBackupConfig = {
      enabled: input.enabled,
      endpoint,
      region,
      bucket,
      prefix,
      accessKeyId,
      secretAccessKey,
      pathStyle: input.pathStyle,
      every: input.every,
      keep: input.keep,
    }
    yield* openS3Client(next).pipe(Effect.mapError(cause => error(cause.message)))
    const sealed = yield* sealer
      .seal(secretAccessKey)
      .pipe(Effect.mapError(cause => error(cause.message)))
    const destinationChanged =
      existing === undefined ||
      existing.endpoint !== endpoint ||
      existing.region !== region ||
      existing.bucket !== bucket ||
      trimSlashes(existing.prefix) !== prefix ||
      existing.pathStyle !== input.pathStyle
    yield* sqlite(sql`
      INSERT INTO backup_config (
        id, enabled, endpoint, region, bucket, prefix, access_key_id, secret_access_key,
        path_style, every, keep, last_backup_at, last_backup_key, last_backup_size, last_error
      ) VALUES (
        1, ${next.enabled ? 1 : 0}, ${next.endpoint}, ${next.region}, ${next.bucket}, ${next.prefix},
        ${next.accessKeyId}, ${sealed}, ${next.pathStyle ? 1 : 0}, ${next.every}, ${next.keep},
        NULL, NULL, NULL, NULL
      )
      ON CONFLICT (id) DO UPDATE SET
        enabled = excluded.enabled,
        endpoint = excluded.endpoint,
        region = excluded.region,
        bucket = excluded.bucket,
        prefix = excluded.prefix,
        access_key_id = excluded.access_key_id,
        secret_access_key = excluded.secret_access_key,
        path_style = excluded.path_style,
        every = excluded.every,
        keep = excluded.keep,
        last_backup_at = CASE WHEN ${destinationChanged ? 1 : 0} THEN NULL ELSE last_backup_at END,
        last_backup_key = CASE WHEN ${destinationChanged ? 1 : 0} THEN NULL ELSE last_backup_key END,
        last_backup_size = CASE WHEN ${destinationChanged ? 1 : 0} THEN NULL ELSE last_backup_size END,
        last_error = CASE WHEN ${destinationChanged ? 1 : 0} THEN NULL ELSE last_error END
    `)
    return yield* state()
  })

  const clear = Effect.fn('Backups.clear')(function* () {
    yield* sqlite(sql`DELETE FROM backup_config WHERE id = 1`)
    return yield* state()
  })

  const test = Effect.fn('Backups.test')(function* () {
    const target = yield* client()
    yield* target.s3.testConnection.pipe(Effect.mapError(cause => error(cause.message)))
  })

  const execute = Effect.fn('Backups.execute')(function* () {
    const target = yield* client()
    const stored = target.config
    const tempRoot = path.join(options.dataDir, '.backup-tmp')
    yield* fs
      .makeDirectory(tempRoot, { recursive: true, mode: 0o700 })
      .pipe(Effect.mapError(cause => error(cause.message)))
    const outcome = yield* Effect.result(
      Effect.scoped(
        Effect.acquireUseRelease(
          fs
            .makeTempDirectory({ directory: tempRoot, prefix: 'upload-' })
            .pipe(Effect.mapError(cause => error(cause.message))),
          staging =>
            Effect.gen(function* () {
              const created = yield* createBackup({
                dataDir: options.dataDir,
                destinationDir: staging,
                appKey: options.appKey,
              }).pipe(Effect.mapError(cause => error(cause.message)))
              const key = `${normalizePrefix(stored.prefix)}${path.basename(created.path)}`
              const bytes = yield* fs
                .readFile(created.path)
                .pipe(Effect.mapError(cause => error(cause.message)))
              yield* target.s3
                .putObject(key, bytes, 'application/octet-stream')
                .pipe(Effect.mapError(cause => error(cause.message)))
              return { key, size: bytes.length }
            }),
          staging => fs.remove(staging, { recursive: true, force: true }).pipe(Effect.ignore),
        ),
      ),
    )
    if (Result.isFailure(outcome)) {
      const message = outcome.failure.message
      if (yield* sameDestination(stored)) {
        yield* sqlite(sql`UPDATE backup_config SET last_error = ${message} WHERE id = 1`)
      }
      return yield* error(message)
    }
    const uploaded = outcome.success
    let pruneError: string | undefined
    if (stored.keep > 0) {
      const listed = yield* Effect.result(
        target.s3
          .listObjects(normalizePrefix(stored.prefix))
          .pipe(Effect.mapError(cause => error(cause.message))),
      )
      if (Result.isFailure(listed)) pruneError = listed.failure.message
      else {
        for (const doomed of backupsToDelete(
          listed.success,
          stored.keep,
          normalizePrefix(stored.prefix),
          uploaded.key,
        )) {
          const deleted = yield* Effect.result(
            target.s3.deleteObject(doomed).pipe(Effect.mapError(cause => error(cause.message))),
          )
          if (Result.isFailure(deleted)) {
            pruneError = deleted.failure.message
            break
          }
        }
      }
    }
    const at = yield* nowSeconds
    if (yield* sameDestination(stored)) {
      yield* sqlite(sql`
        UPDATE backup_config
        SET last_backup_at = ${at}, last_backup_key = ${uploaded.key},
          last_backup_size = ${uploaded.size}, last_error = ${pruneError ?? null}
        WHERE id = 1
      `)
    }
    if (pruneError !== undefined) return yield* error(pruneError)
  })

  const begin = Ref.modify(running, current =>
    current ? ([false, current] as const) : ([true, current] as const),
  )

  const run = Effect.fn('Backups.run')(function* () {
    yield* client()
    if (!(yield* begin)) return yield* error('A backup is already in progress')
    yield* execute().pipe(Effect.ensuring(Ref.set(running, false)), Effect.forkScoped)
    return yield* state()
  })

  const list = Effect.fn('Backups.list')(function* () {
    const target = yield* client()
    const scope = normalizePrefix(target.config.prefix)
    const objects = yield* target.s3
      .listObjects(scope)
      .pipe(Effect.mapError(cause => error(cause.message)))
    return objects
      .filter(object => isScopedBackup(object.key, scope))
      .toSorted((a, b) => backupOrder(a, b))
      .map(object => ({
        key: object.key,
        size: object.size,
        lastModified: object.lastModified ?? null,
      }))
  })

  const tick = Effect.gen(function* () {
    const current = yield* config()
    if (current === undefined || !current.enabled) return
    const status = yield* row()
    const now = yield* nowSeconds
    const due =
      status?.last_backup_at === null || status?.last_backup_at === undefined
        ? true
        : now - status.last_backup_at >= current.every
    if (!due) return
    if (!(yield* begin)) return
    yield* execute().pipe(Effect.ensuring(Ref.set(running, false)), Effect.result)
  })

  yield* tick.pipe(
    Effect.catch(error => Effect.logWarning(`backup scheduler failed: ${error.message}`)),
    Effect.repeat(Schedule.spaced('60 seconds')),
    Effect.forkScoped,
  )

  return Backups.of({
    state: state(),
    save,
    clear: clear(),
    test: test(),
    run: run(),
    list: list(),
  })
})
