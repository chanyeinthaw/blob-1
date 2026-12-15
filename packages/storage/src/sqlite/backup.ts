import { Context, Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
import type { RequestPayload, BackupStatusView } from '@blob-1/contracts'
import { SqliteClient } from '@effect/sql-sqlite-bun'
import { problem } from '@blob-1/shared'
const validate = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* sql<{ integrity_check: string }>`pragma integrity_check`
  if (row?.integrity_check !== 'ok') return yield* problem('Invalid database')
})
export const validateSnapshot = (filename: string) =>
  validate.pipe(Effect.provide(SqliteClient.layer({ filename, readonly: true })))
export interface Config extends Omit<
  RequestPayload<'backups.set'>,
  'enabled' | 'pathStyle' | 'secretAccessKey'
> {
  enabled: number
  pathStyle: number
  sealed: string
}
const repository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return {
    status: () =>
      sql<
        Config & BackupStatusView
      >`select enabled,endpoint,region,bucket,prefix,access_key_id accessKeyId,secret_access_key sealed,path_style pathStyle,every,keep,last_backup_at lastBackupAt,last_backup_key lastBackupKey,last_backup_size lastBackupSize,last_error lastError from backup_config`,
    save: ({
      enabled,
      endpoint,
      region,
      bucket,
      prefix,
      accessKey,
      secret,
      pathStyle,
      every,
      keep,
    }: {
      enabled: number
      endpoint: string
      region: string
      bucket: string
      prefix: string
      accessKey: string
      secret: string
      pathStyle: number
      every: number
      keep: number
    }) =>
      sql`insert into backup_config(id,enabled,endpoint,region,bucket,prefix,access_key_id,secret_access_key,path_style,every,keep) values(1,${enabled},${endpoint},${region},${bucket},${prefix},${accessKey},${secret},${pathStyle},${every},${keep}) on conflict(id) do update set enabled=excluded.enabled,endpoint=excluded.endpoint,region=excluded.region,bucket=excluded.bucket,prefix=excluded.prefix,access_key_id=excluded.access_key_id,secret_access_key=excluded.secret_access_key,path_style=excluded.path_style,every=excluded.every,keep=excluded.keep`,
    complete: ({
      now,
      key,
      size,
      error,
    }: {
      now: number
      key: string
      size: number
      error: string | null
    }) =>
      sql`update backup_config set last_backup_at=${now},last_backup_key=${key},last_backup_size=${size},last_error=${error}`,
    fail: (message: string) => sql`update backup_config set last_error=${message}`,
    disable: () => sql`update backup_config set enabled=0`,
    snapshot: (file: string) => sql`vacuum into ${file}`,
    builtinExtensionIds: () =>
      sql<{ id: string }>`select id from extensions where origin='builtin'`,
  }
})
export class BackupStore extends Context.Service<BackupStore, Effect.Success<typeof repository>>()(
  '@blob-1/storage/sqlite/backup/BackupStore',
) {}
export const BackupStoreLive = Layer.effect(BackupStore, repository)
