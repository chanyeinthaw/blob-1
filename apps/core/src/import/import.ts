import { Database as SqliteDatabase, type SQLQueryBindings } from 'bun:sqlite'

import { BunServices } from '@effect/platform-bun'
import { Effect, FileSystem, Layer, Path, Predicate, Result, Schema } from 'effect'
import { SecureRandom } from 'effect/crypto'
import { Hex } from 'effect/encoding'

import type { AppKey, DerivedKey, KeyRecord } from '../store/crypto.ts'
import { createKeyRecord, deriveKey, seal, unseal, verifyKeyRecord } from '../store/crypto.ts'
import { migrateDatabase } from '../store/openDatabase.ts'

const DEFAULT_AGENT_ID = 'default'
const SIDECAR_SUFFIXES = ['', '-wal', '-shm', '-journal'] as const
const VALID_BOT_ID = /^[a-z0-9][a-z0-9-]{0,31}$/

class ImportError extends Schema.TaggedError<ImportError, { readonly brand: unique symbol }>()(
  'ImportError',
  { message: Schema.String },
) {}

export interface ImportOptions {
  readonly fromDir: string
  readonly dataDir: string
  readonly appKey: AppKey
}

interface TableCount {
  readonly table: string
  readonly rows: number
}

interface ImportSummary {
  readonly databasePath: string
  readonly counts: ReadonlyArray<TableCount>
  readonly resealedValues: number
  readonly notes: ReadonlyArray<string>
}

type SqlValue = string | number | bigint | Uint8Array | null
type Row = Record<string, SqlValue>
type Bindings = Array<SQLQueryBindings>

interface SourceFile {
  readonly agentId: string
  readonly path: string
  readonly label: string
}

interface SourceDatabase {
  readonly agentId: string
  readonly label: string
  readonly db: SqliteDatabase
  readonly key: DerivedKey | undefined
}

interface IdAllocator {
  readonly used: Set<bigint>
  next: bigint
}

interface ImportContext {
  readonly target: SqliteDatabase
  readonly targetKey: DerivedKey
  readonly counts: Map<string, number>
  readonly notes: Array<string>
  readonly idAllocators: Map<string, IdAllocator>
  resealedValues: number
}

interface CopySpec {
  readonly targetTable: string
  readonly sourceTable?: string
  readonly columns: ReadonlyArray<string>
  readonly orderBy?: string
}

const summaryTables = [
  'agents',
  'memory_messages',
  'memory_nodes',
  'memory_views',
  'memory_view_parts',
  'sessions',
  'messages',
  'message_images',
  'task_choices',
  'providers',
  'models',
  'model_images',
  'model_reasoning',
  'model_enabled',
  'agent_models',
  'schedules',
  'watches',
  'checkin',
  'clock',
  'pending_events',
  'skills',
  'skill_files',
  'agent_skill_modes',
  'mcp_servers',
  'mcp_tokens',
  'mcp_oauth_states',
  'agent_mcp_disabled',
  'secrets',
  'instructions',
  'web_password',
  'web_sessions',
  'web_messages',
  'usage_events',
  'destinations',
  'homes',
  'public_url',
] as const

const skippedNotes = [
  'skipped environments: remote environment state is not imported',
  'skipped browser_profiles/browser_kept_tabs: browser state is not imported',
  'skipped bot_avatars: avatars are not imported',
  'skipped messenger_tokens: messenger credentials are not imported',
  'skipped access_defaults/access_rules/interaction_modes/reply_modes/messenger_defaults/inbox_pending/inbox_batches/seen_threads/pending_threads: Discord-only state is not imported',
  'skipped webhooks and callbacks: inbound HTTP endpoints are not imported',
  'skipped public_files: shared file records are not imported',
  'skipped backup_config: backup configuration is not imported',
  'skipped secret_requests/secret_shares: ephemeral secret exchange state is not imported',
  'settings/bot_models/utility_model/decision_model were merged into agent_models',
  'bots.browser_profile, settings.auto_respond and destinations.last_message have no new-schema column and were not imported',
]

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
  new ImportError({ message: `${operation}: ${causeMessage(cause)}` })

const tryImport = <A>(operation: string, run: () => A) =>
  Effect.try({ try: run, catch: cause => failure(operation, cause) })

const cryptoFailure = (operation: string) => (error: { readonly message: string }) =>
  new ImportError({ message: `${operation}: ${error.message}` })

const sqlitePath = (path: string) => path.replaceAll("'", "''")

const fsyncPath = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  yield* Effect.scoped(fs.open(path, { flag: 'r' }).pipe(Effect.flatMap(file => file.sync)))
})

const pathEntryExists = Effect.fn('Import.pathEntryExists')(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  return yield* fs.lstat(path).pipe(
    Effect.as(true),
    Effect.catchIf(isNotFound, () => Effect.succeed(false)),
    mapFailure(`cannot inspect ${path}`),
  )
})

const makeOwnerOnlyDir = Effect.fn('Import.makeOwnerOnlyDir')(function* (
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

const cleanupDir = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  yield* fs.remove(path, { recursive: true, force: true }).pipe(Effect.ignore)
})

const liveLockPid = Effect.fn('Import.liveLockPid')(function* (path: string) {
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

const refuseLiveLauncherLock = Effect.fn('Import.refuseLiveLauncherLock')(function* (
  dataDir: string,
  label: string,
) {
  const pathService = yield* Path.Path
  const pid = yield* liveLockPid(pathService.join(dataDir, '.lock'))
  if (pid !== undefined) {
    return yield* new ImportError({
      message: `${label} data dir is locked by live pid ${pid}; stop serve before importing`,
    })
  }
})

const acquireLock = Effect.fn('Import.acquireLock')(function* (lockPath: string) {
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
          ? new ImportError({
              message: `another import is already in progress (lock exists: ${lockPath})`,
            })
          : failure(`cannot create import lock ${lockPath}`, cause),
      ),
    )
})

const releaseLock = Effect.fnUntraced(function* (lockPath: string) {
  const fs = yield* FileSystem.FileSystem
  yield* fs.remove(lockPath, { force: true }).pipe(Effect.ignore)
})

const validatePlainFile = Effect.fn('Import.validatePlainFile')(function* (
  path: string,
  label: string,
) {
  const fs = yield* FileSystem.FileSystem
  const metadata = yield* fs.lstat(path).pipe(mapFailure(`cannot inspect ${path}`))
  if (metadata.type === 'SymbolicLink') {
    return yield* new ImportError({ message: `${label} is a symlink: ${path}` })
  }
  if (metadata.type !== 'File') {
    return yield* new ImportError({ message: `${label} is not a regular file: ${path}` })
  }
})

const validateTargetFiles = Effect.fn('Import.validateTargetFiles')(function* (
  databasePath: string,
) {
  const databaseExists = yield* pathEntryExists(databasePath)
  for (const suffix of SIDECAR_SUFFIXES) {
    const path = `${databasePath}${suffix}`
    if (!(yield* pathEntryExists(path))) continue
    if (!databaseExists && suffix !== '') {
      return yield* new ImportError({
        message: `${path} exists without its agent.db; the target data dir is not fresh`,
      })
    }
    yield* validatePlainFile(path, 'target database file')
  }
})

const snapshotDatabase = Effect.fn('Import.snapshotDatabase')(function* (
  source: string,
  destination: string,
  operation: string,
) {
  const fs = yield* FileSystem.FileSystem
  const pathService = yield* Path.Path
  yield* fs
    .makeDirectory(pathService.dirname(destination), {
      recursive: true,
      mode: 0o700,
    })
    .pipe(mapFailure(operation))
  yield* tryImport(operation, () => {
    const db = new SqliteDatabase(source, { strict: true, safeIntegers: true })
    try {
      db.run('PRAGMA busy_timeout = 5000')
      db.run(`VACUUM INTO '${sqlitePath(destination)}'`)
    } finally {
      db.close()
    }
  })
  yield* fs.chmod(destination, 0o600).pipe(mapFailure(operation))
})

const openDatabase = (path: string) =>
  tryImport(`cannot open ${path}`, () => {
    const db = new SqliteDatabase(path, { strict: true, safeIntegers: true })
    db.run('PRAGMA busy_timeout = 5000')
    db.run('PRAGMA foreign_keys = ON')
    return db
  })

const withDatabase = <A, E>(path: string, use: (db: SqliteDatabase) => Effect.Effect<A, E>) =>
  Effect.acquireUseRelease(openDatabase(path), use, db =>
    Effect.sync(() => db.close()).pipe(Effect.ignore),
  )

const queryRows = (db: SqliteDatabase, operation: string, sql: string) =>
  tryImport(operation, () => db.query<Row, []>(sql).all())

const queryTypedRows = <T>(db: SqliteDatabase, operation: string, sql: string) =>
  tryImport(operation, () => db.query<T, []>(sql).all())

const queryRow = (db: SqliteDatabase, operation: string, sql: string) =>
  tryImport(operation, () => db.query<Row, []>(sql).get() ?? undefined)

const runRows = (
  db: SqliteDatabase,
  operation: string,
  sql: string,
  rows: ReadonlyArray<Bindings>,
) =>
  tryImport(operation, () => {
    if (rows.length === 0) return
    const statement = db.prepare<unknown, SQLQueryBindings[]>(sql)
    for (const row of rows) statement.run(...row)
  })

const insertRows = (
  db: SqliteDatabase,
  table: string,
  columns: ReadonlyArray<string>,
  rows: ReadonlyArray<Bindings>,
) => {
  const placeholders = columns.map(() => '?').join(', ')
  return runRows(
    db,
    `cannot write ${table}`,
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`,
    rows,
  )
}

const addCount = (ctx: ImportContext, table: string, rows: number) => {
  ctx.counts.set(table, (ctx.counts.get(table) ?? 0) + rows)
}

const columnValues = (row: Row, columns: ReadonlyArray<string>) =>
  columns.map(column => row[column] ?? null)

const copyScopedPlain = Effect.fn('Import.copyScopedPlain')(function* (
  ctx: ImportContext,
  source: SourceDatabase,
  spec: CopySpec,
) {
  const sourceTable = spec.sourceTable ?? spec.targetTable
  const orderBy = spec.orderBy === undefined ? '' : ` ORDER BY ${spec.orderBy}`
  const rows = yield* queryRows(
    source.db,
    `cannot read ${sourceTable} from ${source.label}`,
    `SELECT ${spec.columns.join(', ')} FROM ${sourceTable}${orderBy}`,
  )
  const values = rows.map(row => [source.agentId, ...columnValues(row, spec.columns)])
  yield* insertRows(ctx.target, spec.targetTable, ['agent_id', ...spec.columns], values)
  addCount(ctx, spec.targetTable, rows.length)
})

const copyRootPlain = Effect.fn('Import.copyRootPlain')(function* (
  ctx: ImportContext,
  source: SourceDatabase,
  spec: CopySpec,
) {
  const sourceTable = spec.sourceTable ?? spec.targetTable
  const orderBy = spec.orderBy === undefined ? '' : ` ORDER BY ${spec.orderBy}`
  const rows = yield* queryRows(
    source.db,
    `cannot read ${sourceTable} from ${source.label}`,
    `SELECT ${spec.columns.join(', ')} FROM ${sourceTable}${orderBy}`,
  )
  const values = rows.map(row => columnValues(row, spec.columns))
  yield* insertRows(ctx.target, spec.targetTable, spec.columns, values)
  addCount(ctx, spec.targetTable, rows.length)
})

const allocatorFor = (ctx: ImportContext, table: string) => {
  const existing = ctx.idAllocators.get(table)
  if (existing !== undefined) return existing
  const allocator: IdAllocator = { used: new Set(), next: 1n }
  ctx.idAllocators.set(table, allocator)
  return allocator
}

type AutoIdRow = Row & { readonly id: bigint }

const copyScopedAutoId = Effect.fn('Import.copyScopedAutoId')(function* (
  ctx: ImportContext,
  source: SourceDatabase,
  spec: CopySpec,
) {
  const sourceTable = spec.sourceTable ?? spec.targetTable
  const rows = yield* tryImport(`cannot read ${sourceTable} from ${source.label}`, () =>
    source.db
      .query<AutoIdRow, []>(`SELECT id, ${spec.columns.join(', ')} FROM ${sourceTable} ORDER BY id`)
      .all(),
  )
  const result = yield* tryImport(`cannot write ${spec.targetTable}`, () => {
    const allocator = allocatorFor(ctx, spec.targetTable)
    const columns = ['agent_id', 'id', ...spec.columns]
    const placeholders = columns.map(() => '?').join(', ')
    const statement = ctx.target.prepare<unknown, SQLQueryBindings[]>(
      `INSERT INTO ${spec.targetTable} (${columns.join(', ')}) VALUES (${placeholders})`,
    )
    let remapped = 0
    for (const row of rows) {
      const desired = row.id
      let assigned = desired
      if (allocator.used.has(assigned)) {
        assigned = allocator.next
        while (allocator.used.has(assigned)) assigned += 1n
        remapped += 1
      }
      allocator.used.add(assigned)
      if (assigned + 1n > allocator.next) allocator.next = assigned + 1n
      statement.run(source.agentId, assigned, ...columnValues(row, spec.columns))
    }
    return { rows: rows.length, remapped }
  })
  if (result.remapped > 0) {
    const key = `${spec.targetTable}-remapped`
    const existing = ctx.counts.get(key) ?? 0
    ctx.counts.set(key, existing + result.remapped)
  }
  addCount(ctx, spec.targetTable, result.rows)
})

const tableExists = (db: SqliteDatabase, table: string) =>
  tryImport(`cannot inspect table ${table}`, () => {
    const row = db
      .query<{ readonly present: number | bigint }, [string]>(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?) AS present",
      )
      .get(table)
    return row?.present === 1 || row?.present === 1n
  })

const readKeyRecord = (db: SqliteDatabase, label: string) =>
  tryImport(
    `cannot read app_key from ${label}`,
    () =>
      db.query<KeyRecord, []>('SELECT salt, canary FROM app_key WHERE id = 1').get() ?? undefined,
  )

const verifySourceKey = Effect.fn('Import.verifySourceKey')(function* (
  appKey: AppKey,
  db: SqliteDatabase,
  label: string,
) {
  const record = yield* readKeyRecord(db, label)
  if (record === undefined) return undefined
  return yield* verifyKeyRecord(appKey, record).pipe(
    Effect.mapError(error =>
      error._tag === 'WrongAppKey'
        ? new ImportError({ message: `BLOB_1_APP_KEY does not match ${label}` })
        : new ImportError({ message: `cannot verify the app key for ${label}` }),
    ),
  )
})

const makeSource = Effect.fn('Import.makeSource')(function* (
  appKey: AppKey,
  file: SourceFile,
  db: SqliteDatabase,
) {
  const key = yield* verifySourceKey(appKey, db, file.label)
  return { agentId: file.agentId, label: file.label, db, key }
})

const resealStored = Effect.fn('Import.resealStored')(function* (
  ctx: ImportContext,
  source: SourceDatabase,
  stored: string | null,
  table: string,
  column: string,
  keepEmptyMap = false,
) {
  if (stored === null) return null
  if (keepEmptyMap && stored === '{}') return stored

  let plaintext = stored
  if (stored.startsWith('enc:v1:')) {
    if (source.key === undefined) {
      return yield* new ImportError({
        message: `${table}.${column} is sealed in ${source.label}, but that database has no app_key record`,
      })
    }
    plaintext = yield* unseal(source.key, stored).pipe(
      Effect.mapError(cryptoFailure(`cannot unseal ${table}.${column} from ${source.label}`)),
    )
  }
  const sealed = yield* seal(ctx.targetKey, plaintext).pipe(
    Effect.mapError(cryptoFailure(`cannot reseal ${table}.${column} from ${source.label}`)),
  )
  ctx.resealedValues += 1
  return sealed
})

const importAgents = Effect.fn('Import.importAgents')(function* (
  ctx: ImportContext,
  source: SourceDatabase,
) {
  const rows = yield* queryRows(
    source.db,
    `cannot read bots from ${source.label}`,
    "SELECT id, name, enabled, created_at, generation, environment FROM bots ORDER BY CASE WHEN id = 'default' THEN 0 ELSE 1 END, created_at, id",
  )
  const values = rows.map(row =>
    columnValues(row, ['id', 'name', 'enabled', 'created_at', 'generation', 'environment']),
  )
  yield* runRows(
    ctx.target,
    'cannot write agents',
    `INSERT INTO agents (id, name, enabled, created_at, generation, environment)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         name = excluded.name,
         enabled = excluded.enabled,
         created_at = excluded.created_at,
         generation = excluded.generation,
         environment = excluded.environment`,
    values,
  )
  addCount(ctx, 'agents', rows.length)
})

const importMemory = Effect.fn('Import.importMemory')(function* (
  ctx: ImportContext,
  source: SourceDatabase,
) {
  const tables: ReadonlyArray<CopySpec> = [
    {
      targetTable: 'memory_messages',
      columns: ['i', 'kind', 'text', 'size', 'date', 'more', 'meta'],
      orderBy: 'i',
    },
    {
      targetTable: 'memory_nodes',
      columns: ['l', 'i', 'text', 'size'],
      orderBy: 'l, i',
    },
    { targetTable: 'memory_views', columns: ['name', 'batch'], orderBy: 'name' },
    {
      targetTable: 'memory_view_parts',
      columns: ['view', 'start', 'l', 'i'],
      orderBy: 'view, start',
    },
  ]
  for (const spec of tables) yield* copyScopedPlain(ctx, source, spec)
})

const importSessions = Effect.fn('Import.importSessions')(function* (
  ctx: ImportContext,
  source: SourceDatabase,
) {
  const tables: ReadonlyArray<CopySpec> = [
    {
      targetTable: 'sessions',
      columns: ['id', 'usage_tokens', 'usage_boundary'],
      orderBy: 'id',
    },
    {
      targetTable: 'messages',
      columns: [
        'session_id',
        'position',
        'role',
        'content',
        'tool_call_id',
        'tool_name',
        'details',
      ],
      orderBy: 'session_id, position',
    },
    {
      targetTable: 'message_images',
      columns: ['session_id', 'position', 'idx', 'mime', 'data'],
      orderBy: 'session_id, position, idx',
    },
    {
      targetTable: 'task_choices',
      columns: ['id', 'provider', 'model', 'reasoning'],
      orderBy: 'id',
    },
  ]
  for (const spec of tables) yield* copyScopedPlain(ctx, source, spec)
})

interface ProviderImportRow {
  readonly id: string
  readonly api: string
  readonly base_url: string
  readonly api_key: string | null
}

const importProvidersAndModels = Effect.fn('Import.importProvidersAndModels')(function* (
  ctx: ImportContext,
  source: SourceDatabase,
) {
  const providers = yield* queryTypedRows<ProviderImportRow>(
    source.db,
    `cannot read providers from ${source.label}`,
    'SELECT id, api, base_url, api_key FROM providers ORDER BY id',
  )
  const providerValues: Array<Bindings> = []
  for (const row of providers) {
    const apiKey = yield* resealStored(ctx, source, row.api_key, 'providers', 'api_key')
    providerValues.push([row.id, row.api, row.base_url, apiKey])
  }
  yield* insertRows(ctx.target, 'providers', ['id', 'api', 'base_url', 'api_key'], providerValues)
  addCount(ctx, 'providers', providers.length)

  const plainTables: ReadonlyArray<CopySpec> = [
    {
      targetTable: 'models',
      columns: ['provider', 'id', 'context_window', 'context_limit'],
      orderBy: 'provider, id',
    },
    { targetTable: 'model_images', columns: ['provider', 'model'], orderBy: 'provider, model' },
    {
      targetTable: 'model_reasoning',
      columns: ['provider', 'model', 'level', 'value'],
      orderBy: 'provider, model, level',
    },
  ]
  for (const spec of plainTables) yield* copyRootPlain(ctx, source, spec)

  if (yield* tableExists(source.db, 'model_enabled')) {
    yield* copyRootPlain(ctx, source, {
      targetTable: 'model_enabled',
      columns: ['provider', 'model'],
      orderBy: 'provider, model',
    })
  } else {
    const seeded = yield* tryImport('cannot derive legacy model_enabled rows', () => {
      const enabled = new Map<string, Bindings>()
      const valid = new Set(
        source.db
          .query<{ readonly provider: string; readonly id: string }, []>(
            'SELECT provider, id FROM models',
          )
          .all()
          .map(row => `${row.provider}\0${row.id}`),
      )
      const add = (provider: string | null, model: string | null) => {
        if (provider === null || model === null || !valid.has(`${provider}\0${model}`)) return
        enabled.set(`${provider}\0${model}`, [provider, model])
      }
      const settings = source.db
        .query<
          {
            readonly default_provider: string | null
            readonly default_model: string | null
            readonly compaction_provider: string | null
            readonly compaction_model: string | null
          },
          []
        >(
          'SELECT default_provider, default_model, compaction_provider, compaction_model FROM settings WHERE id = 1',
        )
        .get()
      if (settings !== null) {
        add(settings.default_provider, settings.default_model)
        add(settings.compaction_provider, settings.compaction_model)
      }
      const utility = source.db
        .query<{ readonly provider: string; readonly model: string }, []>(
          'SELECT provider, model FROM utility_model WHERE id = 1',
        )
        .get()
      if (utility !== null) add(utility.provider, utility.model)
      const decision = source.db
        .query<{ readonly provider: string; readonly model: string }, []>(
          'SELECT provider, model FROM decision_model WHERE id = 1',
        )
        .get()
      if (decision !== null) add(decision.provider, decision.model)
      const botModels = source.db
        .query<
          {
            readonly default_provider: string | null
            readonly default_model: string | null
            readonly compaction_provider: string | null
            readonly compaction_model: string | null
            readonly utility_provider: string | null
            readonly utility_model: string | null
            readonly decision_provider: string | null
            readonly decision_model: string | null
          },
          []
        >(
          `SELECT default_provider, default_model, compaction_provider, compaction_model,
                    utility_provider, utility_model, decision_provider, decision_model
             FROM bot_models`,
        )
        .all()
      for (const row of botModels) {
        add(row.default_provider, row.default_model)
        add(row.compaction_provider, row.compaction_model)
        add(row.utility_provider, row.utility_model)
        add(row.decision_provider, row.decision_model)
      }
      return [...enabled.values()]
    })
    yield* insertRows(ctx.target, 'model_enabled', ['provider', 'model'], seeded)
    addCount(ctx, 'model_enabled', seeded.length)
    ctx.notes.push(
      'model_enabled was missing in the Rust database and was rebuilt from assigned models',
    )
  }
})

const agentModelColumns = [
  'agent_id',
  'default_provider',
  'default_model',
  'reasoning',
  'compaction_provider',
  'compaction_model',
  'compaction_reasoning',
  'utility_provider',
  'utility_model',
  'utility_reasoning',
  'decision_provider',
  'decision_model',
] as const

const nullableRowValues = (row: Row | undefined, columns: ReadonlyArray<string>) =>
  columns.map(column => row?.[column] ?? null)

const defaultAgentModelValues = (
  settings: Row,
  utility: Row | undefined,
  decision: Row | undefined,
) => [
  DEFAULT_AGENT_ID,
  ...columnValues(settings, agentModelColumns.slice(1, 7)),
  ...nullableRowValues(utility, ['provider', 'model', 'reasoning']),
  ...nullableRowValues(decision, ['provider', 'model']),
]

const botModelValues = (rows: ReadonlyArray<Row>) => {
  const values: Array<Bindings> = []
  for (const row of rows) {
    if (row.bot_id === DEFAULT_AGENT_ID) continue
    values.push([row.bot_id ?? null, ...columnValues(row, agentModelColumns.slice(1))])
  }
  return values
}

const importAgentModels = Effect.fn('Import.importAgentModels')(function* (
  ctx: ImportContext,
  source: SourceDatabase,
) {
  const settings = yield* queryRow(
    source.db,
    `cannot read settings from ${source.label}`,
    `SELECT default_provider, default_model, reasoning, compaction_provider, compaction_model, compaction_reasoning
       FROM settings WHERE id = 1`,
  )
  if (settings === undefined) {
    return yield* new ImportError({ message: `${source.label} has no settings row` })
  }
  const utility = yield* queryRow(
    source.db,
    `cannot read utility_model from ${source.label}`,
    'SELECT provider, model, reasoning FROM utility_model WHERE id = 1',
  )
  const decision = yield* queryRow(
    source.db,
    `cannot read decision_model from ${source.label}`,
    'SELECT provider, model FROM decision_model WHERE id = 1',
  )
  const rows = yield* queryRows(
    source.db,
    `cannot read bot_models from ${source.label}`,
    `SELECT bot_id, default_provider, default_model, reasoning,
              compaction_provider, compaction_model, compaction_reasoning,
              utility_provider, utility_model, utility_reasoning,
              decision_provider, decision_model
       FROM bot_models ORDER BY bot_id`,
  )
  const values: Array<Bindings> = [
    defaultAgentModelValues(settings, utility, decision),
    ...botModelValues(rows),
  ]
  yield* insertRows(ctx.target, 'agent_models', agentModelColumns, values)
  addCount(ctx, 'agent_models', values.length)
})

const importAutomation = Effect.fn('Import.importAutomation')(function* (
  ctx: ImportContext,
  source: SourceDatabase,
) {
  yield* copyScopedAutoId(ctx, source, {
    targetTable: 'schedules',
    columns: ['text', 'at', 'cron', 'timezone', 'to_dest', 'reply', 'next_due'],
  })
  yield* copyScopedAutoId(ctx, source, {
    targetTable: 'watches',
    columns: ['text', 'to_dest', 'reply', 'until'],
  })
  const singletons: ReadonlyArray<CopySpec> = [
    {
      targetTable: 'checkin',
      columns: ['id', 'every', 'days', 'start_hour', 'end_hour', 'discord_inbox'],
    },
    { targetTable: 'clock', columns: ['id', 'timezone'] },
  ]
  for (const spec of singletons) yield* copyScopedPlain(ctx, source, spec)
  yield* copyScopedAutoId(ctx, source, {
    targetTable: 'pending_events',
    columns: ['source', 'name', 'for_token', 'payload', 'created_at'],
  })
})

const importSkills = Effect.fn('Import.importSkills')(function* (
  ctx: ImportContext,
  source: SourceDatabase,
) {
  const tables: ReadonlyArray<CopySpec> = [
    { targetTable: 'skills', columns: ['name', 'description', 'hash'], orderBy: 'name' },
    {
      targetTable: 'skill_files',
      columns: ['skill', 'path', 'mode', 'content'],
      orderBy: 'skill, path',
    },
  ]
  for (const spec of tables) yield* copyScopedPlain(ctx, source, spec)
})

const importAgentSkillModes = Effect.fn('Import.importAgentSkillModes')(function* (
  ctx: ImportContext,
  source: SourceDatabase,
) {
  const rows = yield* queryRows(
    source.db,
    `cannot read bot_skill_modes from ${source.label}`,
    'SELECT bot_id, name, mode FROM bot_skill_modes ORDER BY bot_id, name',
  )
  const values = rows.map(row => [row.bot_id ?? null, row.name ?? null, row.mode ?? null])
  yield* insertRows(ctx.target, 'agent_skill_modes', ['agent_id', 'name', 'mode'], values)
  addCount(ctx, 'agent_skill_modes', rows.length)
})

interface McpServerImportRow {
  readonly id: string
  readonly transport: string
  readonly command: string | null
  readonly args: string
  readonly env: string
  readonly url: string | null
  readonly headers: string
  readonly enabled: bigint
}

const importMcpServers = Effect.fn('Import.importMcpServers')(function* (
  ctx: ImportContext,
  source: SourceDatabase,
) {
  const servers = yield* queryTypedRows<McpServerImportRow>(
    source.db,
    `cannot read mcp_servers from ${source.label}`,
    'SELECT id, transport, command, args, env, url, headers, enabled FROM mcp_servers ORDER BY id',
  )
  const values: Array<Bindings> = []
  for (const row of servers) {
    const env = yield* resealStored(ctx, source, row.env, 'mcp_servers', 'env', true)
    const headers = yield* resealStored(ctx, source, row.headers, 'mcp_servers', 'headers', true)
    values.push([row.id, row.transport, row.command, row.args, env, row.url, headers, row.enabled])
  }
  yield* insertRows(
    ctx.target,
    'mcp_servers',
    ['id', 'transport', 'command', 'args', 'env', 'url', 'headers', 'enabled'],
    values,
  )
  addCount(ctx, 'mcp_servers', servers.length)
})

interface McpTokenImportRow {
  readonly server: string
  readonly credentials: string | null
  readonly registration: string | null
}

const importMcpTokens = Effect.fn('Import.importMcpTokens')(function* (
  ctx: ImportContext,
  source: SourceDatabase,
) {
  const tokens = yield* queryTypedRows<McpTokenImportRow>(
    source.db,
    `cannot read mcp_tokens from ${source.label}`,
    'SELECT server, credentials, registration FROM mcp_tokens ORDER BY server',
  )
  const values: Array<Bindings> = []
  for (const row of tokens) {
    const credentials = yield* resealStored(
      ctx,
      source,
      row.credentials,
      'mcp_tokens',
      'credentials',
    )
    const registration = yield* resealStored(
      ctx,
      source,
      row.registration,
      'mcp_tokens',
      'registration',
    )
    values.push([row.server, credentials, registration])
  }
  yield* insertRows(ctx.target, 'mcp_tokens', ['server', 'credentials', 'registration'], values)
  addCount(ctx, 'mcp_tokens', tokens.length)
})

interface McpOauthStateImportRow {
  readonly csrf: string
  readonly server: string
  readonly state: string
  readonly created: bigint
}

const importMcpOauthStates = Effect.fn('Import.importMcpOauthStates')(function* (
  ctx: ImportContext,
  source: SourceDatabase,
) {
  const states = yield* queryTypedRows<McpOauthStateImportRow>(
    source.db,
    `cannot read mcp_oauth_states from ${source.label}`,
    'SELECT csrf, server, state, created FROM mcp_oauth_states ORDER BY csrf',
  )
  const values: Array<Bindings> = []
  for (const row of states) {
    const state = yield* resealStored(ctx, source, row.state, 'mcp_oauth_states', 'state')
    values.push([row.csrf, row.server, state, row.created])
  }
  yield* insertRows(ctx.target, 'mcp_oauth_states', ['csrf', 'server', 'state', 'created'], values)
  addCount(ctx, 'mcp_oauth_states', states.length)
})

const importAgentMcpDisabled = Effect.fn('Import.importAgentMcpDisabled')(function* (
  ctx: ImportContext,
  source: SourceDatabase,
) {
  const disabled = yield* queryRows(
    source.db,
    `cannot read bot_mcp_disabled from ${source.label}`,
    'SELECT bot_id, server_id FROM bot_mcp_disabled ORDER BY bot_id, server_id',
  )
  const values = disabled.map(row => [row.bot_id ?? null, row.server_id ?? null])
  yield* insertRows(ctx.target, 'agent_mcp_disabled', ['agent_id', 'server_id'], values)
  addCount(ctx, 'agent_mcp_disabled', disabled.length)
})

const importMcp = Effect.fn('Import.importMcp')(function* (
  ctx: ImportContext,
  source: SourceDatabase,
) {
  yield* importMcpServers(ctx, source)
  yield* importMcpTokens(ctx, source)
  yield* importMcpOauthStates(ctx, source)
  yield* importAgentMcpDisabled(ctx, source)
})

interface SecretImportRow {
  readonly name: string
  readonly value: string
  readonly created_at: bigint
  readonly updated_at: bigint
}

const importSecretsInstructionsAndMessages = Effect.fn(
  'Import.importSecretsInstructionsAndMessages',
)(function* (ctx: ImportContext, source: SourceDatabase) {
  const secrets = yield* queryTypedRows<SecretImportRow>(
    source.db,
    `cannot read secrets from ${source.label}`,
    'SELECT name, value, created_at, updated_at FROM secrets ORDER BY name',
  )
  const secretValues: Array<Bindings> = []
  for (const row of secrets) {
    const value = yield* resealStored(ctx, source, row.value, 'secrets', 'value')
    secretValues.push([source.agentId, row.name, value, row.created_at, row.updated_at])
  }
  yield* insertRows(
    ctx.target,
    'secrets',
    ['agent_id', 'name', 'value', 'created_at', 'updated_at'],
    secretValues,
  )
  addCount(ctx, 'secrets', secrets.length)

  yield* copyScopedPlain(ctx, source, {
    targetTable: 'instructions',
    columns: ['id', 'text'],
  })
  yield* copyScopedAutoId(ctx, source, {
    targetTable: 'web_messages',
    columns: ['bot', 'text', 'created_at'],
  })
  yield* copyScopedAutoId(ctx, source, {
    targetTable: 'usage_events',
    columns: ['ts', 'kind', 'provider', 'model', 'input_tokens', 'cached_tokens', 'output_tokens'],
  })

  const relationships: ReadonlyArray<CopySpec> = [
    {
      targetTable: 'destinations',
      columns: ['id', 'messenger', 'channel', 'thread', 'dm'],
      orderBy: 'id',
    },
    { targetTable: 'homes', columns: ['messenger', 'target'], orderBy: 'messenger' },
  ]
  for (const spec of relationships) yield* copyScopedPlain(ctx, source, spec)
})

const importWebPasswordSessionsAndPublicUrl = Effect.fn(
  'Import.importWebPasswordSessionsAndPublicUrl',
)(function* (ctx: ImportContext, source: SourceDatabase) {
  const password = yield* queryRow(
    source.db,
    `cannot read web_password from ${source.label}`,
    'SELECT hash FROM web_password WHERE id = 1',
  )
  if (password !== undefined) {
    yield* runRows(
      ctx.target,
      'cannot write web_password',
      `INSERT INTO web_password (id, hash) VALUES (1, ?)
         ON CONFLICT (id) DO UPDATE SET hash = excluded.hash`,
      [[password.hash ?? null]],
    )
    addCount(ctx, 'web_password', 1)
  } else {
    const existing = yield* queryRow(
      ctx.target,
      'cannot inspect target web_password',
      'SELECT hash FROM web_password WHERE id = 1',
    )
    if (existing !== undefined) {
      ctx.notes.push('the Rust database has no web password; kept the target setup password')
    }
  }

  yield* copyRootPlain(ctx, source, {
    targetTable: 'web_sessions',
    columns: ['hash', 'expires', 'renewed'],
    orderBy: 'hash',
  })

  const publicUrl = yield* queryRow(
    source.db,
    `cannot read public_url from ${source.label}`,
    'SELECT url FROM public_url WHERE id = 1',
  )
  if (publicUrl !== undefined) {
    yield* runRows(
      ctx.target,
      'cannot write public_url',
      `INSERT INTO public_url (id, url) VALUES (1, ?)
         ON CONFLICT (id) DO UPDATE SET url = excluded.url`,
      [[publicUrl.url ?? null]],
    )
    addCount(ctx, 'public_url', 1)
  }
})

const importRoot = Effect.fn('Import.importRoot')(function* (
  ctx: ImportContext,
  source: SourceDatabase,
) {
  yield* importAgents(ctx, source)
  yield* importMemory(ctx, source)
  yield* importSessions(ctx, source)
  yield* importProvidersAndModels(ctx, source)
  yield* importAgentModels(ctx, source)
  yield* importAutomation(ctx, source)
  yield* importSkills(ctx, source)
  yield* importAgentSkillModes(ctx, source)
  yield* importMcp(ctx, source)
  yield* importSecretsInstructionsAndMessages(ctx, source)
  yield* importWebPasswordSessionsAndPublicUrl(ctx, source)
})

const importBot = Effect.fn('Import.importBot')(function* (
  ctx: ImportContext,
  source: SourceDatabase,
) {
  yield* importMemory(ctx, source)
  yield* importSessions(ctx, source)
  yield* importAutomation(ctx, source)
  yield* importSkills(ctx, source)
  yield* importSecretsInstructionsAndMessages(ctx, source)
})

const readRoster = Effect.fn('Import.readRoster')(function* (db: SqliteDatabase) {
  const rows = yield* tryImport('cannot read bots from the root database', () =>
    db.query<{ readonly id: string }, []>('SELECT id FROM bots ORDER BY created_at, id').all(),
  )
  if (!rows.some(row => row.id === DEFAULT_AGENT_ID)) {
    return yield* new ImportError({ message: 'the Rust root database has no default bot' })
  }
  return rows.map(row => row.id)
})

const withTransaction = <A, E>(db: SqliteDatabase, effect: Effect.Effect<A, E>) =>
  Effect.acquireUseRelease(
    tryImport('cannot begin the import transaction', () => db.run('BEGIN IMMEDIATE')),
    () =>
      Effect.gen(function* () {
        const value = yield* effect
        yield* tryImport('cannot commit the import transaction', () => db.run('COMMIT'))
        return value
      }),
    () =>
      Effect.sync(() => {
        if (db.inTransaction) db.run('ROLLBACK')
      }).pipe(Effect.ignore),
  )

interface CountRow {
  readonly count: bigint
}

const countTable = (db: SqliteDatabase, table: string) =>
  tryImport(`cannot count ${table}`, () => {
    const row = db.query<CountRow, []>(`SELECT COUNT(*) AS count FROM ${table}`).get()
    return row?.count ?? 0n
  })

const validateFreshTarget = Effect.fn('Import.validateFreshTarget')(function* (db: SqliteDatabase) {
  const agents = yield* tryImport('cannot inspect target agents', () =>
    db.query<{ readonly id: string }, []>('SELECT id FROM agents').all(),
  )
  if (agents.length !== 1 || agents[0]?.id !== DEFAULT_AGENT_ID) {
    return yield* new ImportError({
      message: 'target database is not fresh: it has agents besides the default agent',
    })
  }

  const memoryRows = yield* countTable(db, 'memory_messages')
  if (memoryRows !== 0n) {
    return yield* new ImportError({
      message: 'target database is not fresh: memory_messages is not empty',
    })
  }

  const homes = yield* tryImport('cannot inspect target homes', () =>
    db
      .query<
        { readonly agent_id: string; readonly messenger: string; readonly target: string },
        []
      >('SELECT agent_id, messenger, target FROM homes')
      .all(),
  )
  const seedHomesOnly = homes.every(
    row =>
      row.agent_id === DEFAULT_AGENT_ID && row.messenger === 'web' && row.target === 'dm:owner',
  )
  if (!seedHomesOnly) {
    return yield* new ImportError({
      message: 'target database is not fresh: homes contains rows beyond the initial web home',
    })
  }

  const mustBeEmpty = [
    'providers',
    'models',
    'model_images',
    'model_reasoning',
    'model_enabled',
    'agent_models',
    'memory_nodes',
    'memory_views',
    'memory_view_parts',
    'sessions',
    'messages',
    'message_images',
    'task_choices',
    'destinations',
    'schedules',
    'watches',
    'checkin',
    'clock',
    'pending_events',
    'skills',
    'skill_files',
    'agent_skill_modes',
    'mcp_servers',
    'mcp_tokens',
    'mcp_oauth_states',
    'agent_mcp_disabled',
    'secrets',
    'secret_requests',
    'secret_shares',
    'web_messages',
    'usage_events',
    'instructions',
    'plugins',
    'plugin_versions',
    'plugin_agents',
    'plugin_kv',
    'plugin_secrets',
  ]
  const nonEmpty: Array<string> = []
  for (const table of mustBeEmpty) {
    if ((yield* countTable(db, table)) !== 0n) nonEmpty.push(table)
  }
  if (nonEmpty.length > 0) {
    return yield* new ImportError({
      message: `target database is not fresh; non-empty tables: ${nonEmpty.join(', ')}`,
    })
  }
})

const prepareTargetKey = Effect.fn('Import.prepareTargetKey')(function* (
  appKey: AppKey,
  db: SqliteDatabase,
) {
  const existing = yield* readKeyRecord(db, 'the target database')
  if (existing !== undefined) {
    const key = yield* verifyKeyRecord(appKey, existing).pipe(
      Effect.mapError(error =>
        error._tag === 'WrongAppKey'
          ? new ImportError({ message: 'BLOB_1_APP_KEY does not match the target database' })
          : new ImportError({ message: 'cannot verify the target app key' }),
      ),
    )
    return { key, created: undefined }
  }

  const created = yield* createKeyRecord(appKey).pipe(
    Effect.mapError(cryptoFailure('cannot create the target app key record')),
  )
  const key = yield* deriveKey(appKey, created.salt).pipe(
    Effect.mapError(cryptoFailure('cannot derive the target app key')),
  )
  return { key, created }
})

const prepareStagingTarget = Effect.fn('Import.prepareStagingTarget')(function* (
  targetDatabase: string,
  stagedTarget: string,
) {
  if (yield* pathEntryExists(targetDatabase)) {
    yield* snapshotDatabase(
      targetDatabase,
      stagedTarget,
      `cannot snapshot the target database ${targetDatabase}`,
    )
  } else {
    const fs = yield* FileSystem.FileSystem
    const pathService = yield* Path.Path
    yield* fs
      .makeDirectory(pathService.dirname(stagedTarget), { recursive: true, mode: 0o700 })
      .pipe(mapFailure(`cannot create staging directory for ${stagedTarget}`))
  }
})

interface MovedOriginal {
  readonly preserved: string
  readonly original: string
}

const rollbackOriginals = Effect.fn('Import.rollbackOriginals')(function* (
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

const installStaged = Effect.fn('Import.installStaged')(function* (
  dataDir: string,
  stagedPath: string,
) {
  const fs = yield* FileSystem.FileSystem
  const pathService = yield* Path.Path
  const databasePath = pathService.join(dataDir, 'agent.db')
  const originalsDir = yield* makeOwnerOnlyDir(dataDir, '.import-orig-')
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
    yield* fs.chmod(databasePath, 0o600)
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
    return yield* new ImportError({
      message:
        `cannot install imported database: ${causeMessage(outcome.failure)}; ` +
        `rollback also failed: ${causeMessage(rollback.failure)}; originals preserved at ${originalsDir}`,
    })
  }
  yield* fs.remove(originalsDir, { recursive: true, force: true }).pipe(Effect.ignore)
  return yield* failure('cannot install imported database', outcome.failure)
})

const validateDirectories = Effect.fn('Import.validateDirectories')(function* (
  fromDir: string,
  dataDir: string,
) {
  const fs = yield* FileSystem.FileSystem
  const sourceMetadata = yield* fs
    .stat(fromDir)
    .pipe(mapFailure(`cannot inspect Rust data directory ${fromDir}`))
  if (sourceMetadata.type !== 'Directory') {
    return yield* new ImportError({ message: `${fromDir} is not a directory` })
  }
  if (!(yield* fs.exists(dataDir).pipe(mapFailure(`cannot inspect data directory ${dataDir}`)))) {
    yield* fs
      .makeDirectory(dataDir, { recursive: true, mode: 0o700 })
      .pipe(mapFailure(`cannot create data directory ${dataDir}`))
  }
  const targetMetadata = yield* fs
    .stat(dataDir)
    .pipe(mapFailure(`cannot inspect data directory ${dataDir}`))
  if (targetMetadata.type !== 'Directory') {
    return yield* new ImportError({ message: `${dataDir} is not a directory` })
  }
  yield* refuseLiveLauncherLock(fromDir, 'source')
  yield* refuseLiveLauncherLock(dataDir, 'target')
})

export const importRustData = Effect.fn('Import.rustData')(
  function* (options: ImportOptions) {
    const pathService = yield* Path.Path
    yield* validateDirectories(options.fromDir, options.dataDir)
    const lockPath = pathService.join(options.dataDir, '.import.lock')
    return yield* Effect.acquireUseRelease(
      acquireLock(lockPath),
      () =>
        Effect.acquireUseRelease(
          makeOwnerOnlyDir(options.dataDir, '.import-staging-').pipe(
            mapFailure(`cannot create import staging in ${options.dataDir}`),
          ),
          staging =>
            Effect.gen(function* () {
              const sourceRoot = pathService.join(options.fromDir, 'agent.db')
              yield* validatePlainFile(sourceRoot, 'Rust root database')

              const rootSnapshot = pathService.join(staging, 'sources', 'root', 'agent.db')
              yield* snapshotDatabase(
                sourceRoot,
                rootSnapshot,
                `cannot snapshot the Rust root database ${sourceRoot}`,
              )

              const roster = yield* withDatabase(rootSnapshot, db => readRoster(db))
              const sourceFiles: Array<SourceFile> = [
                { agentId: DEFAULT_AGENT_ID, path: rootSnapshot, label: 'root agent.db' },
              ]
              for (const botId of roster) {
                if (botId === DEFAULT_AGENT_ID) continue
                if (!VALID_BOT_ID.test(botId)) {
                  return yield* new ImportError({
                    message: `invalid bot id in Rust roster: ${botId}`,
                  })
                }
                const sourcePath = pathService.join(options.fromDir, 'bots', botId, 'agent.db')
                if (!(yield* pathEntryExists(sourcePath))) {
                  return yield* new ImportError({
                    message: `registered bot '${botId}' has no database at ${sourcePath}`,
                  })
                }
                yield* validatePlainFile(sourcePath, `Rust database for bot '${botId}'`)
                const snapshot = pathService.join(staging, 'sources', 'bots', botId, 'agent.db')
                yield* snapshotDatabase(
                  sourcePath,
                  snapshot,
                  `cannot snapshot the Rust database for bot '${botId}'`,
                )
                sourceFiles.push({
                  agentId: botId,
                  path: snapshot,
                  label: `bots/${botId}/agent.db`,
                })
              }

              const targetDatabase = pathService.join(options.dataDir, 'agent.db')
              yield* validateTargetFiles(targetDatabase)
              const stagedTarget = pathService.join(staging, 'target', 'agent.db')
              yield* prepareStagingTarget(targetDatabase, stagedTarget)

              const summary = yield* withDatabase(stagedTarget, target =>
                Effect.gen(function* () {
                  yield* migrateDatabase(target).pipe(
                    Effect.mapError(
                      error =>
                        new ImportError({
                          message: `cannot migrate the staging target: ${error.message}`,
                        }),
                    ),
                  )
                  yield* validateFreshTarget(target)
                  const targetKey = yield* prepareTargetKey(options.appKey, target)
                  const ctx: ImportContext = {
                    target,
                    targetKey: targetKey.key,
                    counts: new Map(),
                    notes: [...skippedNotes],
                    idAllocators: new Map(),
                    resealedValues: 0,
                  }

                  yield* withTransaction(
                    target,
                    Effect.gen(function* () {
                      if (targetKey.created !== undefined) {
                        yield* runRows(
                          target,
                          'cannot write app_key',
                          'INSERT INTO app_key (id, salt, canary) VALUES (1, ?, ?)',
                          [[targetKey.created.salt, targetKey.created.canary]],
                        )
                      }
                      yield* tryImport('cannot clear target seed homes', () =>
                        target.run('DELETE FROM homes'),
                      )

                      const [rootFile, ...botFiles] = sourceFiles
                      if (rootFile === undefined) {
                        return yield* new ImportError({
                          message: 'the Rust root database is missing',
                        })
                      }
                      yield* withDatabase(rootFile.path, db =>
                        Effect.gen(function* () {
                          const source = yield* makeSource(options.appKey, rootFile, db)
                          yield* importRoot(ctx, source)
                        }),
                      )
                      for (const botFile of botFiles) {
                        yield* withDatabase(botFile.path, db =>
                          Effect.gen(function* () {
                            const source = yield* makeSource(options.appKey, botFile, db)
                            yield* importBot(ctx, source)
                          }),
                        )
                      }
                    }),
                  )

                  yield* tryImport('cannot checkpoint the imported database', () => {
                    target.run('PRAGMA wal_checkpoint(TRUNCATE)')
                    target.run('PRAGMA journal_mode = DELETE')
                  })
                  return {
                    databasePath: targetDatabase,
                    counts: summaryTables.map(table => ({
                      table,
                      rows: ctx.counts.get(table) ?? 0,
                    })),
                    resealedValues: ctx.resealedValues,
                    notes: [
                      ...ctx.notes,
                      ...[...ctx.counts.entries()]
                        .filter(([key]) => key.endsWith('-remapped'))
                        .map(
                          ([key, count]) =>
                            `${key.slice(0, -'-remapped'.length)}: ${count} id(s) were remapped because old bot databases reuse the same AUTOINCREMENT ids`,
                        ),
                    ],
                  } satisfies ImportSummary
                }),
              )

              const fs = yield* FileSystem.FileSystem
              yield* fs
                .chmod(stagedTarget, 0o600)
                .pipe(mapFailure('cannot protect the staged database'))
              yield* fsyncPath(stagedTarget).pipe(mapFailure('cannot protect the staged database'))
              yield* installStaged(options.dataDir, stagedTarget)
              return summary
            }),
          cleanupDir,
        ),
      () => releaseLock(lockPath),
    )
  },
  Effect.provide(Layer.mergeAll(BunServices.layer, SecureRandom.layerWebCrypto)),
)
