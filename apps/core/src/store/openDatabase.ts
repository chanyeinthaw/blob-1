import { BunFileSystem, BunPath } from '@effect/platform-bun'
import { SqliteMigrator } from '@effect/sql-sqlite-bun'
import { Database as BunSqliteDatabase, type SQLQueryBindings } from 'bun:sqlite'
import { Context, Effect, FileSystem, Layer, Path, Semaphore, Stream } from 'effect'
import { Reactivity } from 'effect/reactivity'
import { SqlClient, SqlConnection, SqlError, Statement } from 'effect/sql'

import { storeError } from './errors.ts'
import { migrations } from './migrations.ts'

const migrationTable = 'effect_sql_migrations'
const migrationTableSql = `CREATE TABLE IF NOT EXISTS ${migrationTable} (
  migration_id integer PRIMARY KEY NOT NULL,
  created_at datetime NOT NULL DEFAULT current_timestamp,
  name VARCHAR(255) NOT NULL
)`

const sqliteParams = (params: ReadonlyArray<unknown>) => {
  // SAFETY: Effect's SQLite compiler only emits primitive values accepted by bun:sqlite bindings.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- the generic SQL compiler cannot preserve bun:sqlite's binding union.
  return params as ReadonlyArray<SQLQueryBindings>
}

const sqlError = (message: string, operation: string) => (cause: unknown) =>
  new SqlError.SqlError({
    reason: SqlError.classifySqliteError(cause, { message, operation }),
  })

interface StoreConnection extends SqlConnection.Connection {
  readonly isTransaction: () => boolean
}

const makeSqlClient = Effect.fnUntraced(function* (db: BunSqliteDatabase) {
  const compiler = Statement.makeCompilerSqlite()

  const prepare = (sqlText: string, useSafeIntegers: boolean) =>
    db.query<SqlConnection.Row, SQLQueryBindings[]>(sqlText).safeIntegers(useSafeIntegers)

  const run = (sqlText: string, params: ReadonlyArray<unknown> = []) =>
    Effect.withFiber(fiber => {
      const useSafeIntegers = Context.get(fiber.context, SqlClient.SafeIntegers)
      try {
        const rows = prepare(sqlText, useSafeIntegers).all(...sqliteParams(params))
        return Effect.succeed(rows)
      } catch (cause) {
        return Effect.fail(sqlError('Failed to execute statement', 'execute')(cause))
      }
    })

  const runValues = (sqlText: string, params: ReadonlyArray<unknown> = []) =>
    Effect.withFiber(fiber => {
      const useSafeIntegers = Context.get(fiber.context, SqlClient.SafeIntegers)
      try {
        const rows = prepare(sqlText, useSafeIntegers).values(...sqliteParams(params))
        return Effect.succeed(rows)
      } catch (cause) {
        return Effect.fail(sqlError('Failed to execute statement', 'executeValues')(cause))
      }
    })

  const connection: StoreConnection = {
    isTransaction: () => db.inTransaction,
    execute(sqlText, params, transformRows) {
      return transformRows === undefined
        ? run(sqlText, params)
        : Effect.map(run(sqlText, params), transformRows)
    },
    executeRaw(sqlText, params) {
      return run(sqlText, params)
    },
    executeValues(sqlText, params) {
      return runValues(sqlText, params)
    },
    executeValuesUnprepared(sqlText, params) {
      return runValues(sqlText, params)
    },
    executeUnprepared(sqlText, params, transformRows) {
      return transformRows === undefined
        ? run(sqlText, params)
        : Effect.map(run(sqlText, params), transformRows)
    },
    executeStream() {
      return Stream.die('executeStream not implemented')
    },
  }

  const { acquirer, borrower, isTransaction, onCommitFailure, transactionAcquirer } =
    SqlClient.makeSqliteAcquirers({
      connection: Effect.succeed(connection),
      semaphore: yield* Semaphore.make(1),
      isTransaction: conn => conn.isTransaction(),
    })

  return yield* SqlClient.make({
    driver: 'sqlite-bun',
    acquirer,
    borrower,
    compiler,
    transactionAcquirer,
    onCommitFailure,
    isTransaction,
    releaseSavepoint: name => `RELEASE SAVEPOINT ${name}`,
    beginTransaction: 'BEGIN IMMEDIATE',
    spanAttributes: [['db.system.name', 'sqlite']],
  }).pipe(Effect.provide(Reactivity.layer))
})

const migrationEffect = Effect.fnUntraced(function* (sqlText: string) {
  const sql = yield* SqlClient.SqlClient
  const statements = sqlText
    .split(';')
    .map(statement => statement.trim())
    .filter(statement => statement.length > 0)
  yield* Effect.forEach(statements, statement => sql.unsafe(statement).pipe(Effect.asVoid), {
    discard: true,
  })
})

const migrationLoader = SqliteMigrator.fromRecord(
  Object.fromEntries(
    migrations.map(migration => [
      `${migration.version}_${migration.name}`,
      migrationEffect(migration.sql),
    ]),
  ),
)

interface UserVersionRow {
  readonly user_version: number
}

const recordLegacyMigrations = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<UserVersionRow>`PRAGMA user_version`.withoutTransform
  const version = rows[0]?.user_version ?? 0
  const legacyMigrations = migrations.filter(migration => migration.version <= version)
  if (legacyMigrations.length === 0) return

  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql.unsafe(migrationTableSql)
      yield* Effect.forEach(
        legacyMigrations,
        migration =>
          sql`INSERT OR IGNORE INTO ${sql(migrationTable)} ${sql.insert({
            migration_id: migration.version,
            name: migration.name,
          })}`.withoutTransform,
        { discard: true },
      )
    }),
  )
})

const migrationProgram = Effect.gen(function* () {
  yield* recordLegacyMigrations
  yield* SqliteMigrator.run({ loader: migrationLoader, table: migrationTable })
})

const migrateWithClient = Effect.fnUntraced(function* (client: SqlClient.SqlClient) {
  yield* migrationProgram.pipe(
    Effect.provideService(SqlClient.SqlClient, client),
    Effect.mapError(storeError('migrateDatabase')),
  )
})

export const migrateDatabase = Effect.fn('Store.migrateDatabase')(function* (
  db: BunSqliteDatabase,
) {
  const sql = yield* makeSqlClient(db)
  yield* migrateWithClient(sql)
})

const protectDatabaseFiles = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  const paths = yield* Path.Path
  const directory = paths.dirname(path)
  yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 })
  yield* fs.chmod(directory, 0o700)
  if (!(yield* fs.exists(path))) {
    yield* fs.writeFileString(path, '', { flag: 'wx', mode: 0o600 })
  }
  yield* fs.chmod(path, 0o600)
  for (const suffix of ['-wal', '-shm']) {
    const sibling = `${path}${suffix}`
    if (yield* fs.exists(sibling)) yield* fs.chmod(sibling, 0o600)
  }
})

const openSqlite = (path: string) =>
  Effect.acquireRelease(
    Effect.try({
      try: () => {
        const db = new BunSqliteDatabase(path, { strict: true })
        try {
          db.run('PRAGMA journal_mode = WAL')
          db.run('PRAGMA synchronous = NORMAL')
          db.run('PRAGMA foreign_keys = ON')
          db.run('PRAGMA busy_timeout = 5000')
          return db
        } catch (cause) {
          db.close()
          throw cause
        }
      },
      catch: storeError('openDatabase'),
    }),
    db => Effect.sync(() => db.close()),
  )

export const openDatabase = (path: string) =>
  Layer.effectContext(
    Effect.gen(function* () {
      if (path !== ':memory:' && path !== '') {
        yield* protectDatabaseFiles(path).pipe(Effect.mapError(storeError('openDatabase')))
      }

      const db = yield* openSqlite(path)
      const sql = yield* makeSqlClient(db)
      yield* migrateWithClient(sql)

      return Context.make(SqlClient.SqlClient, sql)
    }),
  ).pipe(Layer.provide(BunFileSystem.layer), Layer.provide(BunPath.layer))
