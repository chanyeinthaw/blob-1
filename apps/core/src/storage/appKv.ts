import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { changed, now } from '../shared/services.ts'
import { json, parse } from '../shared/encoding.ts'

const namespace = Schema.NonEmptyString
const key = Schema.NonEmptyString
const decode = Schema.decodeUnknownEffect(
  Schema.Union([
    Schema.Struct({ action: Schema.Literal('namespaces') }),
    Schema.Struct({
      action: Schema.Literal('list'),
      namespace,
      prefix: Schema.optional(Schema.String),
    }),
    Schema.Struct({ action: Schema.Literals(['get', 'delete']), namespace, key }),
    Schema.Struct({ action: Schema.Literal('set'), namespace, key, value: Schema.Json }),
  ]),
)
export const appKv = Effect.fn('AppKV.request')(function* (params: Schema.JsonObject) {
  const p = yield* decode(params)
  const sql = yield* SqlClient.SqlClient
  if (p.action === 'namespaces') {
    const rows = yield* sql<{
      namespace: string
    }>`select distinct namespace from app_kv order by namespace`
    return { namespaces: rows.map(row => row.namespace) }
  }
  const ns = p.namespace
  if (p.action === 'list') {
    const prefix = p.prefix ?? ''
    const rows = yield* sql<{
      key: string
      value: string
      updated_at: number
    }>`select key,value,updated_at from app_kv where namespace=${ns} and instr(key,${prefix})=1 order by key`
    return {
      entries: yield* Effect.forEach(rows, row =>
        parse(row.value).pipe(
          Effect.map(value => ({ key: row.key, updated_at: row.updated_at, value })),
        ),
      ),
    }
  }
  if (p.action === 'get') {
    const [row] = yield* sql<{
      value: string
    }>`select value from app_kv where namespace=${ns} and key=${p.key}`
    return { found: !!row, value: row ? yield* parse(row.value) : null }
  }
  if (p.action === 'set') {
    yield* sql`insert or replace into app_kv(namespace,key,value,updated_at) values(${ns},${p.key},${yield* json(p.value)},${yield* now})`
    yield* changed('app-kv:' + ns)
    return { ok: true }
  }
  const rows = yield* sql`delete from app_kv where namespace=${ns} and key=${p.key} returning key`
  if (rows.length) yield* changed('app-kv:' + ns)
  return { deleted: !!rows.length }
})
