import { Clock, Context, Deferred, Effect, Layer, Ref } from 'effect'
import { SqlClient } from 'effect/sql'

import { JobEventEmitError, JobEvents, type JobEvent } from '../jobs/events.ts'
import { storeError, type StoreError } from '../store/errors.ts'

export interface PendingEvent {
  readonly id: number
  readonly agentId: string
  readonly source: string
  readonly name: string
  readonly forToken: string | null
  readonly payload: string
  readonly createdAt: number
}

export interface PendingEventInput {
  readonly agentId: string
  readonly source: string
  readonly name: string
  readonly forToken?: string | null
  readonly payload: string
  readonly createdAt?: number
}

export const insertPendingEvent = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  input: PendingEventInput,
) {
  const createdAt = input.createdAt ?? Math.floor((yield* Clock.currentTimeMillis) / 1000)
  yield* sql`
    INSERT INTO pending_events (agent_id, source, name, for_token, payload, created_at)
    VALUES (
      ${input.agentId},
      ${input.source},
      ${input.name},
      ${input.forToken ?? null},
      ${input.payload},
      ${createdAt}
    )
  `
})

export interface PendingEventsService {
  readonly enqueue: (input: PendingEventInput) => Effect.Effect<number, StoreError>
  readonly next: (agentId: string) => Effect.Effect<PendingEvent | undefined, StoreError>
  readonly all: (agentId: string) => Effect.Effect<ReadonlyArray<PendingEvent>, StoreError>
  readonly delete: (agentId: string, id: number) => Effect.Effect<void, StoreError>
  readonly wake: (agentId: string) => Effect.Effect<void>
  readonly waitSince: (agentId: string, version: number) => Effect.Effect<void>
  readonly version: (agentId: string) => Effect.Effect<number>
}

interface EventRow {
  readonly id: number
  readonly source: string
  readonly name: string
  readonly for_token: string | null
  readonly payload: string
  readonly created_at: number
}

interface AgentSignal {
  readonly version: number
  readonly deferred: Deferred.Deferred<void>
}

const rowToEvent = (agentId: string, row: EventRow) => ({
  id: row.id,
  agentId,
  source: row.source,
  name: row.name,
  forToken: row.for_token,
  payload: row.payload,
  createdAt: row.created_at,
})

export class PendingEvents extends Context.Service<PendingEvents, PendingEventsService>()(
  '@blob-1/core/loops/PendingEvents',
) {
  static readonly layer = Layer.effect(
    PendingEvents,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const signals = yield* Ref.make<ReadonlyMap<string, AgentSignal>>(new Map())

      const signalFor = (agentId: string) =>
        Ref.modify(signals, current => {
          const existing = current.get(agentId)
          if (existing !== undefined) return [existing, current] as const
          const created: AgentSignal = { version: 0, deferred: Deferred.makeUnsafe<void>() }
          return [created, new Map(current).set(agentId, created)] as const
        })

      const notify = Effect.fnUntraced(function* (agentId: string) {
        const deferred = yield* Ref.modify(signals, current => {
          const existing = current.get(agentId) ?? {
            version: 0,
            deferred: Deferred.makeUnsafe<void>(),
          }
          const next: AgentSignal = {
            version: existing.version + 1,
            deferred: Deferred.makeUnsafe<void>(),
          }
          return [existing.deferred, new Map(current).set(agentId, next)] as const
        })
        yield* Deferred.succeed(deferred, undefined)
      })

      const enqueue = Effect.fn('PendingEvents.enqueue')(function* (input: PendingEventInput) {
        const id = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* insertPendingEvent(sql, input)
              const rows = yield* sql<{ readonly id: number }>`
                SELECT last_insert_rowid() AS id
              `
              const row = rows[0]
              if (row === undefined) {
                return yield* storeError('PendingEvents.enqueue')(
                  new Error('pending event id query returned no row'),
                )
              }
              return row.id
            }),
          )
          .pipe(Effect.mapError(storeError('PendingEvents.enqueue')))
        yield* notify(input.agentId)
        return id
      })

      const next = Effect.fn('PendingEvents.next')(function* (agentId: string) {
        const rows = yield* sql<EventRow>`
          SELECT id, source, name, for_token, payload, created_at
          FROM pending_events
          WHERE agent_id = ${agentId}
          ORDER BY id ASC
          LIMIT 1
        `.pipe(Effect.mapError(storeError('PendingEvents.next')))
        const row = rows[0]
        return row === undefined ? undefined : rowToEvent(agentId, row)
      })

      const all = Effect.fn('PendingEvents.all')(function* (agentId: string) {
        const rows = yield* sql<EventRow>`
          SELECT id, source, name, for_token, payload, created_at
          FROM pending_events
          WHERE agent_id = ${agentId}
          ORDER BY id ASC
        `.pipe(Effect.mapError(storeError('PendingEvents.all')))
        return rows.map(row => rowToEvent(agentId, row))
      })

      const remove = Effect.fn('PendingEvents.delete')(function* (agentId: string, id: number) {
        yield* sql`
          DELETE FROM pending_events
          WHERE agent_id = ${agentId} AND id = ${id}
        `.pipe(Effect.mapError(storeError('PendingEvents.delete')))
      })

      const waitSince = Effect.fn('PendingEvents.waitSince')(function* (
        agentId: string,
        version: number,
      ) {
        const signal = yield* signalFor(agentId)
        if (signal.version !== version) return
        yield* Deferred.await(signal.deferred)
      })

      const version = Effect.fn('PendingEvents.version')((agentId: string) =>
        signalFor(agentId).pipe(Effect.map(signal => signal.version)),
      )

      return PendingEvents.of({
        enqueue,
        next,
        all,
        delete: remove,
        wake: notify,
        waitSince,
        version,
      })
    }),
  )
}

const emitJobEvent = (enqueue: PendingEventsService['enqueue'], event: JobEvent) =>
  enqueue({
    agentId: event.agentId,
    source: 'job',
    name: event.jobId,
    forToken: null,
    payload: event.text,
  }).pipe(
    Effect.asVoid,
    Effect.mapError(error => new JobEventEmitError({ message: error.message })),
  )

export const jobEventsLayer = Layer.effect(
  JobEvents,
  Effect.gen(function* () {
    const pending = yield* PendingEvents
    return JobEvents.of({
      emit: Effect.fn('JobEvents.emit')(event => emitJobEvent(pending.enqueue, event)),
    })
  }),
)
