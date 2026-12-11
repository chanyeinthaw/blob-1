import { Context, Effect, Layer, Option, Schema } from 'effect'
import { SqlClient, SqlError } from 'effect/sql'

import { storeError, StoreError } from './errors.ts'

class KvConflict extends Schema.TaggedError<KvConflict, { readonly brand: unique symbol }>()(
  'KvConflict',
  {
    plugin: Schema.String,
    agent: Schema.String,
    key: Schema.String,
    expectedVersion: Schema.Number,
    actualVersion: Schema.NullOr(Schema.Number),
    message: Schema.String,
  },
) {}

interface PluginKvValue {
  readonly value: unknown
  readonly version: number
}

interface PluginKvEntry extends PluginKvValue {
  readonly key: string
  readonly updatedAt: number
}

type PluginKvOperation =
  | {
      readonly type: 'set'
      readonly key: string
      readonly value: unknown
      readonly ifVersion?: number
    }
  | { readonly type: 'delete'; readonly key: string }

export interface PluginKvService {
  readonly get: (
    plugin: string,
    agent: string,
    key: string,
  ) => Effect.Effect<Option.Option<PluginKvValue>, StoreError>
  readonly set: (
    plugin: string,
    agent: string,
    key: string,
    // oxlint-disable-next-line anti-slop/no-unknown-parameters -- plugin values are opaque JSON and Schema.Json validates them here
    value: unknown,
    ifVersion?: number,
  ) => Effect.Effect<number, StoreError | KvConflict>
  readonly list: (
    plugin: string,
    agent: string,
    prefix: string,
  ) => Effect.Effect<ReadonlyArray<PluginKvEntry>, StoreError>
  readonly delete: (
    plugin: string,
    agent: string,
    key: string,
  ) => Effect.Effect<boolean, StoreError>
  readonly batch: (
    plugin: string,
    agent: string,
    operations: ReadonlyArray<PluginKvOperation>,
  ) => Effect.Effect<void, StoreError | KvConflict>
}

export class PluginKv extends Context.Service<PluginKv, PluginKvService>()(
  '@blob-1/core/store/PluginKv',
) {}

const JsonText = Schema.fromJsonString(Schema.Json)
const decodeJsonText = Schema.decodeUnknownEffect(JsonText)
const encodeJsonText = Schema.encodeUnknownEffect(JsonText)

interface KvRow {
  readonly value: string
  readonly version: number
  readonly updated_at: number
}

interface KvListRow extends KvRow {
  readonly key: string
}

interface SetPlan {
  readonly type: 'set'
  readonly key: string
  readonly value: string
  readonly version: number
}

interface DeletePlan {
  readonly type: 'delete'
  readonly key: string
}

type Plan = SetPlan | DeletePlan

interface PlanConflict {
  readonly type: 'conflict'
  readonly key: string
  readonly expectedVersion: number
  readonly actualVersion: number | null
}

type SetPlanResult = SetPlan | PlanConflict

const schemaError = (operation: string) => (cause: Schema.SchemaError) =>
  new StoreError({ operation, message: cause.message, cause })

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- this is the repository boundary where opaque plugin JSON is validated
const encodeJsonValue = (operation: string, value: unknown) =>
  encodeJsonText(value).pipe(Effect.mapError(schemaError(operation)))

const decodeJsonValue = (operation: string, text: string) =>
  decodeJsonText(text).pipe(Effect.mapError(schemaError(operation)))

const conflictError = (
  plugin: string,
  agent: string,
  key: string,
  expectedVersion: number,
  actualVersion: number | null,
) =>
  new KvConflict({
    plugin,
    agent,
    key,
    expectedVersion,
    actualVersion,
    message:
      `plugin_kv conflict for ${plugin}/${agent}/${key}: expected version ${expectedVersion}, ` +
      `found ${actualVersion ?? 'missing'}`,
  })

const makePluginKv = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  const selectRow = Effect.fn('PluginKv.selectRow')(function* (
    plugin: string,
    agent: string,
    key: string,
  ) {
    const rows = yield* sql<KvRow>`
      SELECT value, version, updated_at FROM plugin_kv
      WHERE plugin = ${plugin} AND agent_id = ${agent} AND key = ${key}
    `
    return rows[0]
  })

  const writePlan = Effect.fn('PluginKv.writePlan')(function* (
    plugin: string,
    agent: string,
    plan: Plan,
  ) {
    if (plan.type === 'delete') {
      yield* sql`
        DELETE FROM plugin_kv
        WHERE plugin = ${plugin} AND agent_id = ${agent} AND key = ${plan.key}
      `
      return
    }

    yield* sql`
      INSERT INTO plugin_kv (plugin, agent_id, key, value, version, updated_at)
      VALUES (${plugin}, ${agent}, ${plan.key}, ${plan.value}, ${plan.version}, unixepoch())
      ON CONFLICT (plugin, agent_id, key) DO UPDATE SET
        value = excluded.value,
        version = excluded.version,
        updated_at = excluded.updated_at
    `
  })

  const planSet = Effect.fn('PluginKv.planSet')(function* (
    plugin: string,
    agent: string,
    key: string,
    value: string,
    ifVersion: number | undefined,
  ) {
    const row = yield* selectRow(plugin, agent, key)
    const currentVersion = row?.version ?? 0
    if (ifVersion !== undefined && currentVersion !== ifVersion) {
      const conflict: PlanConflict = {
        type: 'conflict',
        key,
        expectedVersion: ifVersion,
        actualVersion: row?.version ?? null,
      }
      return conflict
    }
    const plan: SetPlanResult = { type: 'set', key, value, version: currentVersion + 1 }
    return plan
  })

  const get = Effect.fn('PluginKv.get')(function* (plugin: string, agent: string, key: string) {
    const row = yield* selectRow(plugin, agent, key).pipe(
      Effect.mapError(storeError('PluginKv.get')),
    )
    if (row === undefined) return Option.none<PluginKvValue>()
    const value = yield* decodeJsonValue('PluginKv.get', row.value)
    return Option.some({ value, version: row.version })
  })

  const set = Effect.fn('PluginKv.set')(function* (
    plugin: string,
    agent: string,
    key: string,
    // oxlint-disable-next-line anti-slop/no-unknown-parameters -- plugin values are opaque JSON and Schema.Json validates them here
    value: unknown,
    ifVersion?: number,
  ) {
    const encoded = yield* encodeJsonValue('PluginKv.set', value)
    const outcome = yield* Effect.catchTags(
      sql.withTransaction(
        Effect.gen(function* () {
          const planned = yield* planSet(plugin, agent, key, encoded, ifVersion)
          if (planned.type === 'conflict') {
            return yield* conflictError(
              plugin,
              agent,
              planned.key,
              planned.expectedVersion,
              planned.actualVersion,
            )
          }
          yield* writePlan(plugin, agent, planned)
          return { version: planned.version }
        }),
      ),
      {
        SqlError: (error: SqlError.SqlError) => Effect.fail(storeError('PluginKv.set')(error)),
      },
    )
    return outcome.version
  })

  const list = Effect.fn('PluginKv.list')(function* (
    plugin: string,
    agent: string,
    prefix: string,
  ) {
    const rows = yield* sql<KvListRow>`
      SELECT key, value, version, updated_at FROM plugin_kv
      WHERE plugin = ${plugin} AND agent_id = ${agent} AND substr(key, 1, ${prefix.length}) = ${prefix}
      ORDER BY key
    `.pipe(Effect.mapError(storeError('PluginKv.list')))
    const entries: Array<PluginKvEntry> = []
    for (const row of rows) {
      const value = yield* decodeJsonValue('PluginKv.list', row.value)
      entries.push({ key: row.key, value, version: row.version, updatedAt: row.updated_at })
    }
    return entries
  })

  const remove = Effect.fn('PluginKv.delete')(function* (
    plugin: string,
    agent: string,
    key: string,
  ) {
    const rows = yield* sql<{ readonly key: string }>`
      DELETE FROM plugin_kv
      WHERE plugin = ${plugin} AND agent_id = ${agent} AND key = ${key}
      RETURNING key
    `.pipe(Effect.mapError(storeError('PluginKv.delete')))
    return rows.length > 0
  })

  const batch = Effect.fn('PluginKv.batch')(function* (
    plugin: string,
    agent: string,
    operations: ReadonlyArray<PluginKvOperation>,
  ) {
    const encodedOperations: Array<
      | {
          readonly type: 'set'
          readonly key: string
          readonly value: string
          readonly ifVersion?: number
        }
      | { readonly type: 'delete'; readonly key: string }
    > = []
    for (const operation of operations) {
      if (operation.type === 'delete') {
        encodedOperations.push(operation)
      } else {
        const value = yield* encodeJsonValue('PluginKv.batch', operation.value)
        if (operation.ifVersion === undefined) {
          encodedOperations.push({ type: 'set', key: operation.key, value })
        } else {
          encodedOperations.push({
            type: 'set',
            key: operation.key,
            value,
            ifVersion: operation.ifVersion,
          })
        }
      }
    }

    yield* Effect.catchTags(
      sql.withTransaction(
        Effect.gen(function* () {
          for (const operation of encodedOperations) {
            if (operation.type === 'delete') {
              yield* writePlan(plugin, agent, operation)
              continue
            }
            const planned = yield* planSet(
              plugin,
              agent,
              operation.key,
              operation.value,
              operation.ifVersion,
            )
            if (planned.type === 'conflict') {
              return yield* conflictError(
                plugin,
                agent,
                planned.key,
                planned.expectedVersion,
                planned.actualVersion,
              )
            }
            yield* writePlan(plugin, agent, planned)
          }
        }),
      ),
      {
        SqlError: (error: SqlError.SqlError) => Effect.fail(storeError('PluginKv.batch')(error)),
      },
    )
  })

  return PluginKv.of({ get, set, list, delete: remove, batch })
})

export const pluginKvLayer = Layer.effect(PluginKv, makePluginKv)
