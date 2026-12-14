import { Effect, FileSystem, Path, Redacted, Result, Schedule, Semaphore, Stream } from 'effect'
import { BackupStore } from '@blob-1/storage/backup'
import type { RequestPayload } from '@blob-1/contracts'
import { changed, now, problem, Settings, ok } from '@blob-1/shared'
import { token } from '@blob-1/shared/crypto'
import { Vault } from '@blob-1/secrets/vault'
import { snapshot } from './snapshot.ts'
import { list, send, timestamp, type Bucket } from './s3.ts'

const status = Effect.gen(function* () {
  const db = yield* BackupStore
  const [row] = yield* db.status()
  return row
})
const view = Effect.gen(function* () {
  const row = yield* status
  const config = row
    ? {
        enabled: !!row.enabled,
        endpoint: row.endpoint,
        region: row.region,
        bucket: row.bucket,
        prefix: row.prefix,
        accessKeyId: row.accessKeyId,
        hasSecretAccessKey: !!row.sealed,
        pathStyle: !!row.pathStyle,
        every: row.every,
        keep: row.keep,
      }
    : null
  return {
    config,
    status: {
      lastBackupAt: row?.lastBackupAt ?? null,
      lastBackupKey: row?.lastBackupKey ?? null,
      lastBackupSize: row?.lastBackupSize ?? null,
      lastError: row?.lastError ?? null,
    },
  }
})
const save = Effect.fn('Backup.save')(function* (p: RequestPayload<'backups.set'>) {
  const db = yield* BackupStore
  const secret = p.secretAccessKey
    ? yield* (yield* Vault).seal(p.secretAccessKey)
    : (yield* status)?.sealed
  if (!secret) return yield* problem('Missing secret access key')
  if (!URL.canParse(p.endpoint) || !/^https?:\/\//.test(p.endpoint) || !p.bucket)
    return yield* problem('Invalid S3 endpoint or bucket')
  yield* db.save({
    enabled: Number(p.enabled),
    endpoint: p.endpoint,
    region: p.region,
    bucket: p.bucket,
    prefix: p.prefix,
    accessKey: p.accessKeyId,
    secret,
    pathStyle: Number(p.pathStyle),
    every: Math.max(3600, p.every),
    keep: Math.max(0, p.keep),
  })
  return ok
})
const bucket = Effect.gen(function* () {
  const row = yield* status
  if (!row) return yield* problem('Configure S3 backups first')
  const prefix = row.prefix.replace(/^\/+|\/+$/g, '')
  const secret = Redacted.make(yield* (yield* Vault).open(row.sealed))
  return { ...row, prefix: prefix ? prefix + '/' : '', pathStyle: !!row.pathStyle, secret }
})
const prune = Effect.fn('Backup.prune')(function* (config: Bucket, key: string, keep: number) {
  if (!keep) return 0
  const removed = (yield* list(config)).filter(o => o.key !== key).slice(keep - 1)
  for (const item of removed) yield* send(config, 'DELETE', item.key)
  return removed.length
})
export const upload = Effect.fn('Backup.upload')(function* (directory: string) {
  const db = yield* BackupStore
  const config = yield* bucket
  const fs = yield* FileSystem.FileSystem
  const temp = yield* fs.makeTempDirectoryScoped()
  const file = (yield* Path.Path).join(temp, 'backup')
  yield* snapshot(directory).pipe(Stream.run(fs.sink(file, { mode: 0o600 })))
  const size = Number((yield* fs.stat(file)).size)
  const key =
    config.prefix +
    'blob-1-backup-' +
    (yield* timestamp) +
    '-' +
    (yield* token).slice(0, 8) +
    '.tar.gz.enc'
  yield* send(config, 'PUT', key, file)
  const result = yield* Effect.result(prune(config, key, config.keep))
  const pruneError = Result.isFailure(result) ? result.failure.message : null
  yield* db.complete({ now: yield* now, key, size, error: pruneError })
  return {
    key,
    size,
    databases: 1,
    pruned: Result.isSuccess(result) ? result.success : 0,
    pruneError,
  }
}, Effect.scoped)
export const backups = Effect.gen(function* () {
  const db = yield* BackupStore
  const lock = yield* Semaphore.make(1)
  const run = upload((yield* Settings).dataDir).pipe(
    lock.withPermits(1),
    Effect.tapError(e => db.fail(e.message)),
    Effect.ensuring(changed('backups')),
  )
  yield* Effect.gen(function* () {
    const cfg = yield* status
    if (cfg?.enabled && (cfg.lastBackupAt ?? 0) + cfg.every <= (yield* now)) yield* run
  }).pipe(
    Effect.catch(Effect.logError),
    Effect.repeat(Schedule.spaced('1 minute')),
    Effect.forkScoped,
  )
  return {
    get: () => view,
    set: save,
    disable: () => db.disable().pipe(Effect.as(ok)),
    run: () => run,
    list: () =>
      bucket.pipe(
        Effect.flatMap(list),
        Effect.map(objects => ({ objects })),
      ),
  }
})
