import { Effect } from 'effect'
import type { SqlClient } from 'effect/sql'

import { storeError } from '../store/errors.ts'

export interface Schedule {
  readonly id: number
  readonly text: string
  readonly at: string | null
  readonly cron: string | null
  readonly timezone: string
  readonly toDest: number | null
  readonly reply: string | null
  readonly nextDue: number
}

export interface Watch {
  readonly id: number
  readonly text: string
  readonly toDest: number | null
  readonly reply: string | null
  readonly until: number | null
}

export interface Checkin {
  readonly every: number
  readonly days: string
  readonly startHour: number
  readonly endHour: number
  readonly discordInbox: boolean
}

interface ScheduleRow {
  readonly id: number
  readonly text: string
  readonly at: string | null
  readonly cron: string | null
  readonly timezone: string
  readonly to_dest: number | null
  readonly reply: string | null
  readonly next_due: number
}

interface WatchRow {
  readonly id: number
  readonly text: string
  readonly to_dest: number | null
  readonly reply: string | null
  readonly until: number | null
}

interface CheckinRow {
  readonly every: number
  readonly days: string
  readonly start_hour: number
  readonly end_hour: number
  readonly discord_inbox: number
}

const schedule = (row: ScheduleRow) => ({
  id: row.id,
  text: row.text,
  at: row.at,
  cron: row.cron,
  timezone: row.timezone,
  toDest: row.to_dest,
  reply: row.reply,
  nextDue: row.next_due,
})

const watch = (row: WatchRow) => ({
  id: row.id,
  text: row.text,
  toDest: row.to_dest,
  reply: row.reply,
  until: row.until,
})

export const addSchedule = Effect.fn('CalendarStore.addSchedule')(
  function* (sql: SqlClient.SqlClient, agentId: string, value: Omit<Schedule, 'id'>) {
    const rows = yield* sql<{ readonly id: number }>`
    INSERT INTO schedules (agent_id, text, at, cron, timezone, to_dest, reply, next_due)
    VALUES (${agentId}, ${value.text}, ${value.at}, ${value.cron}, ${value.timezone}, ${value.toDest}, ${value.reply}, ${value.nextDue})
    RETURNING id
  `
    return rows[0]?.id ?? 0
  },
  Effect.mapError(storeError('CalendarStore.addSchedule')),
)

export const listSchedules = Effect.fn('CalendarStore.listSchedules')(
  function* (sql: SqlClient.SqlClient, agentId: string) {
    const rows = yield* sql<ScheduleRow>`
    SELECT id, text, at, cron, timezone, to_dest, reply, next_due
    FROM schedules
    WHERE agent_id = ${agentId}
    ORDER BY next_due, id
  `
    return rows.map(schedule)
  },
  Effect.mapError(storeError('CalendarStore.listSchedules')),
)

export const dueSchedules = Effect.fn('CalendarStore.dueSchedules')(
  function* (sql: SqlClient.SqlClient, agentId: string, now: number) {
    const rows = yield* sql<ScheduleRow>`
    SELECT id, text, at, cron, timezone, to_dest, reply, next_due
    FROM schedules
    WHERE agent_id = ${agentId} AND next_due <= ${now}
    ORDER BY next_due, id
  `
    return rows.map(schedule)
  },
  Effect.mapError(storeError('CalendarStore.dueSchedules')),
)

export const removeSchedule = Effect.fn('CalendarStore.removeSchedule')(
  function* (sql: SqlClient.SqlClient, agentId: string, id: number) {
    const rows = yield* sql<{ readonly id: number }>`
    DELETE FROM schedules
    WHERE agent_id = ${agentId} AND id = ${id}
    RETURNING id
  `
    return rows.length > 0
  },
  Effect.mapError(storeError('CalendarStore.removeSchedule')),
)

export const claimSchedule = Effect.fn('CalendarStore.claimSchedule')(
  function* (
    sql: SqlClient.SqlClient,
    agentId: string,
    id: number,
    due: number,
    nextDue: number | null,
  ) {
    const rows = yield* sql.withTransaction(
      nextDue === null
        ? sql<{ readonly id: number }>`
          DELETE FROM schedules
          WHERE agent_id = ${agentId} AND id = ${id} AND next_due = ${due}
          RETURNING id
        `
        : sql<{ readonly id: number }>`
          UPDATE schedules SET next_due = ${nextDue}
          WHERE agent_id = ${agentId} AND id = ${id} AND next_due = ${due}
          RETURNING id
        `,
    )
    return rows.length > 0
  },
  Effect.mapError(storeError('CalendarStore.claimSchedule')),
)

export const addWatch = Effect.fn('CalendarStore.addWatch')(
  function* (sql: SqlClient.SqlClient, agentId: string, value: Omit<Watch, 'id'>) {
    const rows = yield* sql<{ readonly id: number }>`
    INSERT INTO watches (agent_id, text, to_dest, reply, until)
    VALUES (${agentId}, ${value.text}, ${value.toDest}, ${value.reply}, ${value.until})
    RETURNING id
  `
    return rows[0]?.id ?? 0
  },
  Effect.mapError(storeError('CalendarStore.addWatch')),
)

export const listWatches = Effect.fn('CalendarStore.listWatches')(
  function* (sql: SqlClient.SqlClient, agentId: string) {
    const rows = yield* sql<WatchRow>`
    SELECT id, text, to_dest, reply, until
    FROM watches
    WHERE agent_id = ${agentId}
    ORDER BY id
  `
    return rows.map(watch)
  },
  Effect.mapError(storeError('CalendarStore.listWatches')),
)

export const removeWatch = Effect.fn('CalendarStore.removeWatch')(
  function* (sql: SqlClient.SqlClient, agentId: string, id: number) {
    const rows = yield* sql<{ readonly id: number }>`
    DELETE FROM watches
    WHERE agent_id = ${agentId} AND id = ${id}
    RETURNING id
  `
    return rows.length > 0
  },
  Effect.mapError(storeError('CalendarStore.removeWatch')),
)

export const getCheckin = Effect.fn('CalendarStore.getCheckin')(
  function* (sql: SqlClient.SqlClient, agentId: string) {
    const rows = yield* sql<CheckinRow>`
    SELECT every, days, start_hour, end_hour, discord_inbox
    FROM checkin
    WHERE agent_id = ${agentId} AND id = 1
  `
    const row = rows[0]
    if (row === undefined) return null
    return {
      every: row.every,
      days: row.days,
      startHour: row.start_hour,
      endHour: row.end_hour,
      discordInbox: row.discord_inbox === 1,
    }
  },
  Effect.mapError(storeError('CalendarStore.getCheckin')),
)

export const setCheckin = Effect.fn('CalendarStore.setCheckin')(
  function* (sql: SqlClient.SqlClient, agentId: string, value: Checkin) {
    yield* sql`
    INSERT OR REPLACE INTO checkin (agent_id, id, every, days, start_hour, end_hour, discord_inbox)
    VALUES (${agentId}, 1, ${value.every}, ${value.days}, ${value.startHour}, ${value.endHour}, ${value.discordInbox ? 1 : 0})
  `
  },
  Effect.mapError(storeError('CalendarStore.setCheckin')),
)

export const clearCheckin = Effect.fn('CalendarStore.clearCheckin')(
  function* (sql: SqlClient.SqlClient, agentId: string) {
    yield* sql`
    DELETE FROM checkin
    WHERE agent_id = ${agentId} AND id = 1
  `
  },
  Effect.mapError(storeError('CalendarStore.clearCheckin')),
)

export const getTimezone = Effect.fn('CalendarStore.getTimezone')(
  function* (sql: SqlClient.SqlClient, agentId: string) {
    const rows = yield* sql<{ readonly timezone: string }>`
    SELECT timezone
    FROM clock
    WHERE agent_id = ${agentId} AND id = 1
  `
    return rows[0]?.timezone ?? 'UTC'
  },
  Effect.mapError(storeError('CalendarStore.getTimezone')),
)

export const setTimezone = Effect.fn('CalendarStore.setTimezone')(
  function* (sql: SqlClient.SqlClient, agentId: string, timezone: string) {
    yield* sql`
    INSERT OR REPLACE INTO clock (agent_id, id, timezone)
    VALUES (${agentId}, 1, ${timezone})
  `
  },
  Effect.mapError(storeError('CalendarStore.setTimezone')),
)
