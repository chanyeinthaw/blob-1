import { Effect, FileSystem, Path, Redacted, Result, Schedule, Semaphore, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import type { BackupStatusView, RequestPayload } from '@blob-1/contracts'
import { changed, now, problem, Settings } from '../shared/services.ts'
import { ok, rpc } from '../web/rpc.ts'
import { token } from '../shared/crypto.ts'
import { Vault } from '../security/vault.ts'
import { snapshot } from './snapshot.ts'
import { list, send, timestamp, type Bucket } from './s3.ts'

interface Config extends Omit<
  RequestPayload<'backups.set'>,
  'enabled' | 'pathStyle' | 'secretAccessKey'
> {
  enabled: number
  pathStyle: number
  sealed: string
}
const status = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* sql<
    Config & BackupStatusView
  >`select enabled,endpoint,region,bucket,prefix,access_key_id accessKeyId,secret_access_key sealed,path_style pathStyle,every,keep,last_backup_at lastBackupAt,last_backup_key lastBackupKey,last_backup_size lastBackupSize,last_error lastError from backup_config`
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
  const sql = yield* SqlClient.SqlClient
  const secret = p.secretAccessKey
    ? yield* (yield* Vault).seal(p.secretAccessKey)
    : (yield* status)?.sealed
  if (!secret) return yield* problem('Missing secret access key')
  if (!URL.canParse(p.endpoint) || !/^https?:\/\//.test(p.endpoint) || !p.bucket)
    return yield* problem('Invalid S3 endpoint or bucket')
  yield* sql`insert into backup_config(id,enabled,endpoint,region,bucket,prefix,access_key_id,secret_access_key,path_style,every,keep) values(1,${Number(p.enabled)},${p.endpoint},${p.region},${p.bucket},${p.prefix},${p.accessKeyId},${secret},${Number(p.pathStyle)},${Math.max(3600, p.every)},${Math.max(0, p.keep)}) on conflict(id) do update set enabled=excluded.enabled,endpoint=excluded.endpoint,region=excluded.region,bucket=excluded.bucket,prefix=excluded.prefix,access_key_id=excluded.access_key_id,secret_access_key=excluded.secret_access_key,path_style=excluded.path_style,every=excluded.every,keep=excluded.keep`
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
  const sql = yield* SqlClient.SqlClient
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
  yield* sql`update backup_config set last_backup_at=${yield* now},last_backup_key=${key},last_backup_size=${size},last_error=${pruneError}`
  return {
    key,
    size,
    databases: 1,
    pruned: Result.isSuccess(result) ? result.success : 0,
    pruneError,
  }
}, Effect.scoped)
export const backups = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const lock = yield* Semaphore.make(1)
  const run = upload((yield* Settings).dataDir).pipe(
    lock.withPermits(1),
    Effect.tapError(e => sql`update backup_config set last_error=${e.message}`),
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
  return [
    rpc('backups.get', () => view),
    rpc('backups.set', save),
    rpc('backups.disable', () => sql`update backup_config set enabled=0`.pipe(Effect.as(ok))),
    rpc('backups.run', () => run),
    rpc('backups.list', () =>
      bucket.pipe(
        Effect.flatMap(list),
        Effect.map(objects => ({ objects })),
      ),
    ),
  ] as const
})
