import { BunFileSystem, BunPath } from '@effect/platform-bun'
import {
  Clock,
  Context,
  Effect,
  FileSystem,
  Layer,
  Path,
  Result,
  Schema,
  Schedule,
  Semaphore,
} from 'effect'

import { ToolContext } from '../agent/services/tools.ts'
import type { AgentEnv } from '../agent/api.ts'
import { normalizePrefix, openS3Client, type S3Client, type S3Object } from './s3.ts'

const CONFIG_KEY = 'config/s3'
const STATUS_KEY = 'status/run'
const SECRET_NAME = 's3_secret_key'
const DEFAULT_EVERY_SECONDS = 86_400
const DEFAULT_KEEP = 14
const MAX_KEEP = 10_000

const integer = Schema.Number.check(Schema.isInt({ toJsonSchema: () => ({ type: 'integer' }) }))

export const BackupToolInput = Schema.Struct({
  action: Schema.Literals(['show', 'config', 'clear', 'test', 'now', 'list', 'download']).annotate({
    description: 'What to do',
  }),
  endpoint: Schema.optionalKey(
    Schema.String.annotate({ description: 'S3 endpoint URL, for config' }),
  ),
  region: Schema.optionalKey(
    Schema.String.annotate({
      description: 'Signing region, for config; omitted means auto',
    }),
  ),
  bucket: Schema.optionalKey(Schema.String.annotate({ description: 'S3 bucket, for config' })),
  prefix: Schema.optionalKey(
    Schema.String.annotate({ description: 'Key prefix for backups, for config; may be empty' }),
  ),
  access_key: Schema.optionalKey(
    Schema.String.annotate({ description: 'S3 access key id, for config' }),
  ),
  path_style: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: 'Use endpoint/bucket/key URLs instead of virtual-hosted bucket.endpoint/key',
    }),
  ),
  every: Schema.optionalKey(
    Schema.String.annotate({
      description: 'Backup interval such as 6h, 24h or 7d; minimum 1h, default 24h',
    }),
  ),
  keep: Schema.optionalKey(
    integer
      .check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(MAX_KEEP))
      .annotate({ description: 'Remote backups to retain; 0 keeps all, default 14' }),
  ),
  enabled: Schema.optionalKey(
    Schema.Boolean.annotate({ description: 'Whether scheduled backups are enabled' }),
  ),
  key: Schema.optionalKey(
    Schema.String.annotate({
      description: 'Remote backup object key for download; omit or use latest for the newest',
    }),
  ),
})
export type BackupToolInput = typeof BackupToolInput.Type

export const BACKUP_TOOL_DESCRIPTION =
  'Manage encrypted core database backups in S3-compatible object storage. Actions: show, config, clear, test, now, list, download. config accepts endpoint, region, bucket, prefix, access_key, path_style, every (minimum 1h; 6h/24h/7d style strings), keep and enabled, but never the secret key. After config, if the secret is missing, ask the user for it with request_secret using plugin "backups" and name "s3_secret_key"; never ask them to paste it into chat. download fetches a backup and returns the offline restore command. Only run config, clear, test, or now when asked from web chat.'

class BackupToolError extends Schema.TaggedError<
  BackupToolError,
  { readonly brand: unique symbol }
>()('BackupToolError', { message: Schema.String }) {}

const StoredConfig = Schema.Struct({
  enabled: Schema.Boolean,
  endpoint: Schema.String,
  region: Schema.String,
  bucket: Schema.String,
  prefix: Schema.String,
  accessKeyId: Schema.String,
  pathStyle: Schema.Boolean,
  every: Schema.Int.check(Schema.isGreaterThanOrEqualTo(3600)),
  keep: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(MAX_KEEP)),
})
type StoredConfig = typeof StoredConfig.Type

const StoredStatus = Schema.Struct({
  lastBackupAt: Schema.NullOr(Schema.Int),
  lastBackupKey: Schema.NullOr(Schema.String),
  lastBackupSize: Schema.NullOr(Schema.Natural),
  lastError: Schema.NullOr(Schema.String),
})
type StoredStatus = typeof StoredStatus.Type

interface BackupRun {
  readonly key: string
  readonly size: number
  readonly databases: number
  readonly pruned: number
  readonly pruneError: string | null
  readonly localDeleteError: string | null
}

const emptyStatus: StoredStatus = {
  lastBackupAt: null,
  lastBackupKey: null,
  lastBackupSize: null,
  lastError: null,
}

const decodeConfig = Schema.decodeUnknownEffect(StoredConfig)
const decodeStatus = Schema.decodeUnknownEffect(StoredStatus)
const toolError = (message: string) => new BackupToolError({ message })
const nowSeconds = Clock.currentTimeMillis.pipe(Effect.map(ms => Math.floor(ms / 1000)))
const platformLayer = Layer.mergeAll(BunFileSystem.layer, BunPath.layer)

const clean = (value: string | undefined) => {
  const trimmed = value?.trim()
  return trimmed === '' ? undefined : trimmed
}

const requiredText = Effect.fn('Backups.requiredText')(function* (
  value: string | undefined,
  stored: string | undefined,
  name: string,
) {
  const supplied = clean(value)
  if (supplied !== undefined) return supplied
  if (value !== undefined) return yield* toolError(`${name} cannot be empty`)
  const existing = clean(stored)
  if (existing !== undefined) return existing
  return yield* toolError(`${name} is required`)
})

const parseEvery = Effect.fn('Backups.parseEvery')(function* (
  value: string | undefined,
  stored: number | undefined,
) {
  if (value === undefined) return stored ?? DEFAULT_EVERY_SECONDS
  const match = /^(\d+)([mhd])$/u.exec(value.trim())
  if (match === null) {
    return yield* toolError('every must be an interval like 6h, 24h or 7d')
  }
  const amount = Number(match[1])
  const multiplier = match[2] === 'm' ? 60 : match[2] === 'h' ? 3600 : 86_400
  const seconds = amount * multiplier
  if (!Number.isSafeInteger(seconds) || seconds < 3600) {
    return yield* toolError('every must be at least 1h')
  }
  return seconds
})

const loadConfig = Effect.gen(function* () {
  const entry = yield* Agent.Kv.get(CONFIG_KEY)
  if (entry === null) return undefined
  return yield* decodeConfig(entry.value)
})

const loadStatus = Effect.gen(function* () {
  const entry = yield* Agent.Kv.get(STATUS_KEY)
  if (entry === null) return emptyStatus
  return yield* decodeStatus(entry.value)
})

const destination = (config: StoredConfig) => ({
  endpoint: config.endpoint,
  region: config.region,
  bucket: config.bucket,
  prefix: config.prefix.replace(/^\/+|\/+$/gu, ''),
  pathStyle: config.pathStyle,
})

const sameDestination = (left: StoredConfig, right: StoredConfig) => {
  const a = destination(left)
  const b = destination(right)
  return (
    a.endpoint === b.endpoint &&
    a.region === b.region &&
    a.bucket === b.bucket &&
    a.prefix === b.prefix &&
    a.pathStyle === b.pathStyle
  )
}

const secretInstructions =
  'ask the user for the S3 secret key with request_secret (plugin: "backups", name: "s3_secret_key"); never ask them to paste it into chat'

const requireClient = Effect.gen(function* () {
  const config = yield* loadConfig
  if (config === undefined) return yield* toolError('backup is not configured')
  const secret = yield* Agent.Secrets.get(SECRET_NAME)
  if (secret === null || secret.trim() === '') {
    return yield* toolError(`s3 secret key is not configured; ${secretInstructions}`)
  }
  const client = yield* openS3Client({
    endpoint: config.endpoint,
    region: config.region,
    bucket: config.bucket,
    prefix: config.prefix,
    accessKeyId: config.accessKeyId,
    secretAccessKey: secret,
    pathStyle: config.pathStyle,
  })
  return { config, client }
})

const backupKeyTimestamp = (key: string) => {
  const name = key.slice(key.lastIndexOf('/') + 1)
  const match = /^blob-1-backup-(\d{8}T\d{6}Z)(?:-[0-9a-f]{8})?\.tar\.gz\.enc$/u.exec(name)
  return match?.[1]
}

const isBackupKey = (key: string) => backupKeyTimestamp(key) !== undefined

const backupScope = (prefix: string) => normalizePrefix(prefix)

const isScopedBackup = (key: string, scope: string) =>
  key.startsWith(scope) &&
  !key.slice(scope.length).includes('/') &&
  isBackupKey(key.slice(scope.length))

const compareOptionStrings = (left: string | undefined, right: string | undefined) => {
  if (left === right) return 0
  if (left === undefined) return -1
  if (right === undefined) return 1
  return left < right ? -1 : 1
}

const backupOrder = (left: S3Object, right: S3Object, preferKey: string | undefined) => {
  const leftStamp = backupKeyTimestamp(left.key) ?? ''
  const rightStamp = backupKeyTimestamp(right.key) ?? ''
  if (leftStamp !== rightStamp) return rightStamp < leftStamp ? -1 : 1
  if (preferKey !== undefined) {
    const leftPreferred = left.key === preferKey
    const rightPreferred = right.key === preferKey
    if (leftPreferred !== rightPreferred) return leftPreferred ? -1 : 1
  }
  const modified = compareOptionStrings(right.lastModified, left.lastModified)
  if (modified !== 0) return modified
  if (left.key === right.key) return 0
  return right.key < left.key ? -1 : 1
}

const sortBackups = (objects: ReadonlyArray<S3Object>, scope: string, preferKey?: string) =>
  objects
    .filter(object => isScopedBackup(object.key, scope))
    .toSorted((left, right) => backupOrder(left, right, preferKey))

const backupsToDelete = (
  objects: ReadonlyArray<S3Object>,
  keep: number,
  scope: string,
  currentKey: string,
) =>
  sortBackups(objects, scope, currentKey)
    .slice(keep)
    .map(object => object.key)

const listRemoteBackups = (client: S3Client, prefix: string) =>
  client
    .listObjects(backupScope(prefix))
    .pipe(Effect.map(objects => sortBackups(objects, backupScope(prefix))))

const recordSuccess = Effect.fn('Backups.recordSuccess')(
  function* (config: StoredConfig, key: string, size: number, error: string | null) {
    const current = yield* loadConfig
    if (current === undefined || !sameDestination(current, config)) return
    const at = yield* nowSeconds
    yield* Agent.Kv.set(STATUS_KEY, {
      lastBackupAt: at,
      lastBackupKey: key,
      lastBackupSize: size,
      lastError: error,
    })
  },
  effect => effect.pipe(Effect.ignore),
)

const recordError = Effect.fn('Backups.recordError')(
  function* (config: StoredConfig, error: string) {
    const current = yield* loadConfig
    if (current === undefined || !sameDestination(current, config)) return
    const status = yield* loadStatus
    yield* Agent.Kv.set(STATUS_KEY, { ...status, lastError: error })
  },
  effect => effect.pipe(Effect.ignore),
)

const prune = Effect.fn('Backups.prune')(function* (
  client: S3Client,
  scope: string,
  keep: number,
  currentKey: string,
) {
  const listing = yield* Effect.result(client.listObjects(scope))
  if (Result.isFailure(listing)) return { pruned: 0, error: listing.failure.message }
  let pruned = 0
  for (const key of backupsToDelete(listing.success, keep, scope, currentKey)) {
    const deleted = yield* Effect.result(client.deleteObject(key))
    if (Result.isFailure(deleted)) return { pruned, error: deleted.failure.message }
    pruned += 1
  }
  return { pruned, error: null }
})

const performBackup = Effect.fn('Backups.performBackup')(
  function* (config: StoredConfig, client: S3Client) {
    const fs = yield* FileSystem.FileSystem
    const pathService = yield* Path.Path
    const archive = yield* Agent.Backup.create
    const bytes = yield* fs
      .readFile(archive.path)
      .pipe(
        Effect.mapError(error => toolError(`cannot read local backup archive: ${error.message}`)),
      )
    const scope = backupScope(config.prefix)
    const key = `${scope}${pathService.basename(archive.path)}`
    yield* client.putObject(key, bytes, 'application/octet-stream')

    let pruned = 0
    let pruneError: string | null = null
    if (config.keep > 0) {
      const outcome = yield* prune(client, scope, config.keep, key)
      pruned = outcome.pruned
      pruneError = outcome.error
    }

    const removed = yield* Effect.result(
      fs
        .remove(archive.path, { force: true })
        .pipe(
          Effect.mapError(error =>
            toolError(`cannot delete local backup archive: ${error.message}`),
          ),
        ),
    )
    return {
      key,
      size: archive.bytes,
      databases: 1,
      pruned,
      pruneError,
      localDeleteError: Result.isFailure(removed) ? removed.failure.message : null,
    } satisfies BackupRun
  },
  effect => effect.pipe(Effect.provide(platformLayer)),
)

const formatLines = (lines: ReadonlyArray<string>) => lines.join('\n')
const onOff = (value: boolean) => (value ? 'on' : 'off')
const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`

const configure = Effect.fn('Backups.configure')(
  // oxlint-disable-next-line eslint/complexity -- mirrors the Rust config merge while preserving every omitted stored field.
  function* (input: BackupToolInput) {
    const context = yield* ToolContext
    if (context.origin !== 'web') {
      return yield* toolError('backup configuration can only be changed from web chat')
    }
    const existing = yield* loadConfig
    const endpoint = yield* requiredText(input.endpoint, existing?.endpoint, 'endpoint')
    const bucket = yield* requiredText(input.bucket, existing?.bucket, 'bucket')
    const accessKeyId = yield* requiredText(input.access_key, existing?.accessKeyId, 'access_key')
    const regionInput = clean(input.region)
    if (input.region !== undefined && regionInput === undefined) {
      return yield* toolError('region cannot be empty')
    }
    const every = yield* parseEvery(input.every, existing?.every)
    const config: StoredConfig = {
      enabled: input.enabled ?? existing?.enabled ?? true,
      endpoint,
      region: regionInput ?? existing?.region ?? 'auto',
      bucket,
      prefix: input.prefix?.trim() ?? existing?.prefix ?? '',
      accessKeyId,
      pathStyle: input.path_style ?? existing?.pathStyle ?? false,
      every,
      keep: input.keep ?? existing?.keep ?? DEFAULT_KEEP,
    }
    yield* openS3Client({
      endpoint: config.endpoint,
      region: config.region,
      bucket: config.bucket,
      prefix: config.prefix,
      accessKeyId: config.accessKeyId,
      secretAccessKey: 'validation-only',
      pathStyle: config.pathStyle,
    })
    const resetStatus = existing === undefined || !sameDestination(existing, config)
    yield* Agent.Kv.batch([
      { op: 'set', key: CONFIG_KEY, value: config },
      ...(resetStatus ? [{ op: 'delete', key: STATUS_KEY } as const] : []),
    ])
    const secret = yield* Agent.Secrets.get(SECRET_NAME)
    const missingSecret = secret === null || secret.trim() === ''
    const lines = [
      'backup config saved',
      `enabled: ${onOff(config.enabled)}`,
      `endpoint: ${config.endpoint}`,
      `region: ${config.region}`,
      `bucket: ${config.bucket}`,
      `prefix: ${config.prefix}`,
      `access_key_id: ${config.accessKeyId}`,
      `secret_key: ${missingSecret ? 'unset' : 'set'}`,
      `path_style: ${onOff(config.pathStyle)}`,
      `every: ${config.every}s`,
      `keep: ${config.keep}`,
    ]
    if (missingSecret) lines.push(`secret key missing: ${secretInstructions}`)
    return formatLines(lines)
  },
)

interface BackupsService {
  readonly runTool: (input: BackupToolInput) => Effect.Effect<Schema.Json, Error, ToolContext>
  readonly scheduler: Effect.Effect<void>
}

export class Backups extends Context.Service<Backups, BackupsService>()(
  '@blob-1/plugin-backups/lib/backups',
) {
  static readonly layer = Layer.effect(
    Backups,
    Effect.gen(function* () {
      const agentContext = yield* Effect.context<AgentEnv>()
      const runLock = yield* Semaphore.make(1)
      const pluginDataDir = yield* Agent.Start.dataDir
      let running = false

      const exclusive = Effect.fn('Backups.exclusive')(function* <A, E, R>(
        effect: Effect.Effect<A, E, R>,
      ) {
        if (running) return yield* toolError('A backup is already in progress')
        running = true
        return yield* runLock.withPermit(effect).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              running = false
            }),
          ),
        )
      })

      const runNowExclusive = exclusive(
        Effect.gen(function* () {
          const { config, client } = yield* requireClient
          const outcome = yield* Effect.result(performBackup(config, client))
          if (Result.isFailure(outcome)) {
            yield* recordError(config, outcome.failure.message)
            return yield* toolError(outcome.failure.message)
          }
          const run = outcome.success
          yield* recordSuccess(config, run.key, run.size, run.pruneError)
          return run
        }),
      )

      // oxlint-disable-next-line eslint/complexity -- the Rust show action prints the same flat config and status field set.
      const show = Effect.gen(function* () {
        const isRunning = running
        const config = yield* loadConfig
        const status = yield* loadStatus
        if (config === undefined) {
          return formatLines([
            'not configured',
            `last_backup_at: ${status.lastBackupAt ?? 'never'}`,
            `last_backup_key: ${status.lastBackupKey ?? '-'}`,
            `last_backup_size: ${status.lastBackupSize ?? '-'}`,
            `last_error: ${status.lastError ?? '-'}`,
            `running: ${isRunning ? 'yes' : 'no'}`,
          ])
        }
        const secret = yield* Agent.Secrets.get(SECRET_NAME)
        return formatLines([
          `enabled: ${onOff(config.enabled)}`,
          `endpoint: ${config.endpoint}`,
          `region: ${config.region}`,
          `bucket: ${config.bucket}`,
          `prefix: ${config.prefix}`,
          `access_key_id: ${config.accessKeyId}`,
          `secret_key: ${secret === null || secret.trim() === '' ? 'unset' : 'set'}`,
          `path_style: ${onOff(config.pathStyle)}`,
          `every: ${config.every}s`,
          `keep: ${config.keep}`,
          `last_backup_at: ${status.lastBackupAt ?? 'never'}`,
          `last_backup_key: ${status.lastBackupKey ?? '-'}`,
          `last_backup_size: ${status.lastBackupSize ?? '-'}`,
          `last_error: ${status.lastError ?? '-'}`,
          `running: ${isRunning ? 'yes' : 'no'}`,
        ])
      })

      const clear = Effect.gen(function* () {
        const context = yield* ToolContext
        if (context.origin !== 'web') {
          return yield* toolError('backup configuration can only be cleared from web chat')
        }
        yield* Agent.Kv.batch([
          { op: 'delete', key: CONFIG_KEY },
          { op: 'delete', key: STATUS_KEY },
        ])
        yield* Agent.Secrets.delete(SECRET_NAME)
        return 'backup config cleared'
      })

      const test = Effect.gen(function* () {
        const { client } = yield* requireClient
        yield* client.testConnection
        return 'ok'
      })

      const now = Effect.gen(function* () {
        const context = yield* ToolContext
        if (context.origin !== 'web') {
          return yield* toolError('backup creation can only be invoked from web chat')
        }
        const run = yield* runNowExclusive
        const lines = [
          `uploaded ${run.key} (${run.size} bytes, ${run.databases} databases, ${run.pruned} pruned)`,
        ]
        if (run.pruneError !== null) lines.push(`prune_error: ${run.pruneError}`)
        if (run.localDeleteError !== null) lines.push(`local_delete_error: ${run.localDeleteError}`)
        return formatLines(lines)
      })

      const list = Effect.gen(function* () {
        const { config, client } = yield* requireClient
        const backups = yield* listRemoteBackups(client, config.prefix)
        if (backups.length === 0) return 'no backups'
        return backups
          .map(object => `${object.key}\t${object.size}\t${object.lastModified ?? '-'}`)
          .join('\n')
      })

      const download = Effect.fn('Backups.download')(
        function* (rawKey: string | undefined) {
          const fs = yield* FileSystem.FileSystem
          const pathService = yield* Path.Path
          const { config, client } = yield* requireClient
          const scope = backupScope(config.prefix)
          const key = yield* Effect.gen(function* () {
            const requested = clean(rawKey)
            if (requested !== undefined && requested !== 'latest') return requested
            const backups = yield* listRemoteBackups(client, config.prefix)
            const latest = backups[0]
            if (latest === undefined) return yield* toolError('no backups found in S3')
            return latest.key
          })
          if (!isScopedBackup(key, scope)) {
            return yield* toolError(
              `key '${key}' is not a backup directly inside the configured prefix`,
            )
          }
          const bytes = yield* client.getObject(key)
          const directory = pathService.join(pluginDataDir, 'downloads')
          yield* Effect.gen(function* () {
            yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 })
            yield* fs.chmod(directory, 0o700)
          }).pipe(
            Effect.mapError(error =>
              toolError(`cannot create download directory: ${error.message}`),
            ),
          )
          const path = pathService.join(directory, pathService.basename(key))
          yield* Effect.gen(function* () {
            yield* fs.writeFile(path, bytes, { mode: 0o600 })
            yield* fs.chmod(path, 0o600)
          }).pipe(
            Effect.mapError(error => toolError(`cannot write downloaded backup: ${error.message}`)),
          )
          const coreDataDir = pathService.resolve(pluginDataDir, '../../../..')
          const command = `blob-1 restore --from ${shellQuote(path)} --data-dir ${shellQuote(coreDataDir)}`
          return formatLines([
            `downloaded ${key} (${bytes.length} bytes)`,
            `path: ${path}`,
            `restore_command: ${command}`,
            'stop serve before running restore offline; set BLOB_1_APP_KEY or enter it at the prompt',
          ])
        },
        effect => effect.pipe(Effect.provide(platformLayer)),
      )

      const runTool = (input: BackupToolInput) => {
        switch (input.action) {
          case 'show':
            return show
          case 'config':
            return configure(input)
          case 'clear':
            return clear
          case 'test':
            return test
          case 'now':
            return now
          case 'list':
            return list
          case 'download':
            return download(input.key)
        }
      }

      const due = Effect.gen(function* () {
        const config = yield* loadConfig
        if (config === undefined || !config.enabled) return false
        const status = yield* loadStatus
        if (status.lastBackupAt === null) return true
        return (yield* nowSeconds) - status.lastBackupAt >= config.every
      })

      const schedulerPass = Effect.gen(function* () {
        const check = yield* Effect.result(due)
        if (Result.isFailure(check)) {
          yield* Agent.Log.error(`backup scheduler cannot read config: ${check.failure.message}`)
          return
        }
        if (!check.success || running) return
        const run = yield* Effect.result(runNowExclusive)
        if (Result.isSuccess(run)) {
          yield* Agent.Log.info(
            `backup: uploaded ${run.success.key} (${run.success.size} bytes, ${run.success.databases} databases, ${run.success.pruned} pruned)`,
          )
        } else {
          yield* Agent.Log.error(`backup: ${run.failure.message}`)
        }
      })

      return Backups.of({
        runTool: Effect.fn('Backups.runTool')(input =>
          runTool(input).pipe(Effect.provide(agentContext)),
        ),
        scheduler: schedulerPass.pipe(
          Effect.repeat(Schedule.spaced('60 seconds')),
          Effect.asVoid,
          Effect.provide(agentContext),
        ),
      })
    }),
  )
}
