import { Context, Effect, Layer, Schema } from 'effect'
import { SqlClient } from 'effect/sql'

import { redactCallbackTokens, redactJsonValue } from './redact.ts'
import {
  Kind as KindSchema,
  type MemoryMessage,
  type MemoryNode,
  type MemoryView,
  metaFromStored,
  metaToStored,
  type Part,
  StoredMeta,
  type ViewChange,
  type ViewName,
} from './types.ts'

export class MemoryStoreError extends Schema.TaggedError<
  MemoryStoreError,
  { readonly brand: unique symbol }
>()('MemoryStoreError', { message: Schema.String }) {}

const isMemoryStoreError = Schema.is(MemoryStoreError)

const storeError = (cause: unknown) =>
  isMemoryStoreError(cause)
    ? cause
    : new MemoryStoreError({
        message: cause instanceof Error ? cause.message : String(cause),
      })

interface MessageRow {
  readonly i: number
  readonly kind: string
  readonly text: string
  readonly size: number
  readonly date: string
  readonly more: number
  readonly meta: string | null
}

interface NodeRow {
  readonly l: number
  readonly i: number
  readonly text: string
  readonly size: number
}

interface CountRow {
  readonly count: number
}

interface NextRow {
  readonly next: number
}

interface BatchRow {
  readonly batch: number
}

const sqlInteger = Effect.fnUntraced(function* (value: number) {
  if (!Number.isSafeInteger(value) || value < 0) {
    return yield* new MemoryStoreError({ message: 'memory integer does not fit SQLite' })
  }
  return value
})

const partStart = Effect.fnUntraced(function* (part: Part) {
  const start = part.i * 2 ** part.l
  if (!Number.isSafeInteger(start) || start / 2 ** part.l !== part.i) {
    return yield* new MemoryStoreError({ message: 'invalid memory part' })
  }
  return yield* sqlInteger(start)
})

const decodeJsonText = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.MutableJson))
const decodeStoredMeta = Schema.decodeUnknownEffect(StoredMeta)
const decodeKind = Schema.decodeUnknownEffect(KindSchema)

const decodeMeta = (text: string) =>
  decodeJsonText(text).pipe(
    Effect.flatMap(decodeStoredMeta),
    Effect.map(metaFromStored),
    Effect.mapError(
      error =>
        new MemoryStoreError({
          message: `invalid memory message meta: ${error.message}`,
        }),
    ),
  )

const encodeMeta = (meta: NonNullable<MemoryMessage['meta']>) => {
  const value = metaToStored(meta)
  return JSON.stringify(redactJsonValue(value))
}

const parseMessageRow = Effect.fn('MemoryStore.parseMessageRow')(function* (row: MessageRow) {
  const kind = yield* decodeKind(row.kind).pipe(
    Effect.mapError(
      error =>
        new MemoryStoreError({
          message: `invalid memory kind: ${error.message}`,
        }),
    ),
  )
  const base = {
    i: row.i,
    kind,
    text: row.text,
    size: row.size,
    date: row.date,
    more: row.more === 1,
  }
  if (row.meta === null) {
    return { ...base, meta: undefined }
  }
  const meta = yield* decodeMeta(row.meta)
  return { ...base, meta }
})

export interface MemoryStoreService {
  readonly appendMessages: (
    agentId: string,
    rows: ReadonlyArray<MemoryMessage>,
    changes: ReadonlyArray<ViewChange>,
  ) => Effect.Effect<void, MemoryStoreError>
  readonly message: (
    agentId: string,
    i: number,
  ) => Effect.Effect<MemoryMessage | undefined, MemoryStoreError>
  readonly messageCount: (agentId: string) => Effect.Effect<number, MemoryStoreError>
  readonly node: (
    agentId: string,
    l: number,
    i: number,
  ) => Effect.Effect<MemoryNode | undefined, MemoryStoreError>
  readonly builtNodes: (agentId: string) => Effect.Effect<Array<Part>, MemoryStoreError>
  readonly putNodes: (
    agentId: string,
    nodes: ReadonlyArray<MemoryNode>,
    changes: ReadonlyArray<ViewChange>,
  ) => Effect.Effect<void, MemoryStoreError>
  readonly view: (
    agentId: string,
    name: ViewName,
  ) => Effect.Effect<MemoryView | undefined, MemoryStoreError>
}

export class MemoryStore extends Context.Service<MemoryStore, MemoryStoreService>()(
  '@blob-1/core/memory/store/MemoryStore',
) {
  static readonly layer = Layer.suspend(() => Layer.effect(MemoryStore, makeMemoryStore()))
}

const makeMemoryStore = Effect.fn('MemoryStore.make')(function* () {
  const sql = yield* SqlClient.SqlClient

  const saveViews = Effect.fnUntraced(function* (
    agentId: string,
    changes: ReadonlyArray<ViewChange>,
  ) {
    for (const change of changes) {
      yield* sql`
        INSERT INTO memory_views (agent_id, name, batch)
        VALUES (${agentId}, ${change.view}, ${change.batch ?? false})
        ON CONFLICT(agent_id, name) DO UPDATE SET
          batch = CASE WHEN ${change.batch !== undefined} THEN excluded.batch ELSE memory_views.batch END
      `
      for (const part of change.removed) {
        const start = yield* partStart(part)
        const i = yield* sqlInteger(part.i)
        yield* sql`
          DELETE FROM memory_view_parts
          WHERE agent_id = ${agentId}
            AND view = ${change.view}
            AND start = ${start}
            AND l = ${part.l}
            AND i = ${i}
        `
      }
      for (const part of change.added) {
        const start = yield* partStart(part)
        const i = yield* sqlInteger(part.i)
        yield* sql`
          INSERT INTO memory_view_parts (agent_id, view, start, l, i)
          VALUES (${agentId}, ${change.view}, ${start}, ${part.l}, ${i})
        `
      }
    }
  })

  const appendMessages = Effect.fn('MemoryStore.appendMessages')(function* (
    agentId: string,
    rows: ReadonlyArray<MemoryMessage>,
    changes: ReadonlyArray<ViewChange>,
  ) {
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const nextRows = yield* sql<NextRow>`
            SELECT COALESCE(MAX(i), -1) + 1 AS next
            FROM memory_messages
            WHERE agent_id = ${agentId}
          `
          const nextRow = nextRows[0]
          if (nextRow === undefined) {
            return yield* new MemoryStoreError({ message: 'memory id query returned no row' })
          }
          let next = nextRow.next
          for (const row of rows) {
            const expected = yield* sqlInteger(row.i)
            if (expected !== next) {
              return yield* new MemoryStoreError({ message: 'memory message id mismatch' })
            }
            const meta = row.meta === undefined ? null : encodeMeta(row.meta)
            const size = yield* sqlInteger(row.size)
            yield* sql`
              INSERT INTO memory_messages (agent_id, i, kind, text, size, date, more, meta)
              VALUES (
                ${agentId},
                ${next},
                ${row.kind},
                ${redactCallbackTokens(row.text)},
                ${size},
                ${row.date},
                ${row.more},
                ${meta}
              )
            `
            next += 1
          }
          yield* saveViews(agentId, changes)
        }),
      )
      .pipe(Effect.mapError(storeError))
  })

  const message = Effect.fn('MemoryStore.message')(function* (agentId: string, i: number) {
    const id = yield* sqlInteger(i)
    const rows = yield* sql<MessageRow>`
      SELECT i, kind, text, size, date, more, meta
      FROM memory_messages
      WHERE agent_id = ${agentId} AND i = ${id}
    `.pipe(Effect.mapError(storeError))
    const row = rows[0]
    if (row === undefined) return undefined
    return yield* parseMessageRow(row)
  })

  const messageCount = Effect.fn('MemoryStore.messageCount')(function* (agentId: string) {
    const rows = yield* sql<CountRow>`
      SELECT COUNT(*) AS count
      FROM memory_messages
      WHERE agent_id = ${agentId}
    `.pipe(Effect.mapError(storeError))
    const row = rows[0]
    if (row === undefined) {
      return yield* new MemoryStoreError({ message: 'memory count query returned no row' })
    }
    return row.count
  })

  const node = Effect.fn('MemoryStore.node')(function* (agentId: string, l: number, i: number) {
    const id = yield* sqlInteger(i)
    const rows = yield* sql<NodeRow>`
      SELECT l, i, text, size
      FROM memory_nodes
      WHERE agent_id = ${agentId} AND l = ${l} AND i = ${id}
    `.pipe(Effect.mapError(storeError))
    return rows[0]
  })

  const builtNodes = Effect.fn('MemoryStore.builtNodes')(function* (agentId: string) {
    const rows = yield* sql<Part>`
      SELECT l, i
      FROM memory_nodes
      WHERE agent_id = ${agentId}
      ORDER BY l, i
    `.pipe(Effect.mapError(storeError))
    return [...rows]
  })

  const putNodes = Effect.fn('MemoryStore.putNodes')(function* (
    agentId: string,
    nodes: ReadonlyArray<MemoryNode>,
    changes: ReadonlyArray<ViewChange>,
  ) {
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          for (const memoryNode of nodes) {
            const i = yield* sqlInteger(memoryNode.i)
            const size = yield* sqlInteger(memoryNode.size)
            yield* sql`
              INSERT INTO memory_nodes (agent_id, l, i, text, size)
              VALUES (
                ${agentId},
                ${memoryNode.l},
                ${i},
                ${redactCallbackTokens(memoryNode.text)},
                ${size}
              )
            `
          }
          yield* saveViews(agentId, changes)
        }),
      )
      .pipe(Effect.mapError(storeError))
  })

  const view = Effect.fn('MemoryStore.view')(function* (agentId: string, name: ViewName) {
    const result = yield* Effect.gen(function* () {
      const batches = yield* sql<BatchRow>`
        SELECT batch
        FROM memory_views
        WHERE agent_id = ${agentId} AND name = ${name}
      `
      const batch = batches[0]
      if (batch === undefined) return undefined
      const parts = yield* sql<Part>`
        SELECT l, i
        FROM memory_view_parts
        WHERE agent_id = ${agentId} AND view = ${name}
        ORDER BY start
      `
      return { parts: [...parts], batch: batch.batch === 1 }
    }).pipe(Effect.mapError(storeError))
    return result
  })

  return MemoryStore.of({
    appendMessages,
    message,
    messageCount,
    node,
    builtNodes,
    putNodes,
    view,
  })
})
