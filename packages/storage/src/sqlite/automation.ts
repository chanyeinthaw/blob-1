import { Context, Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
import type { ScheduleItem, WatchItem } from '@blob-1/contracts'

export const discardDisabledInbox = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`delete from inbox_pending where not exists (select 1 from checkin where discord_inbox=1)`
})

const repository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const configure = <A, E>(statement: Effect.Effect<A, E>) =>
    sql.withTransaction(statement.pipe(Effect.andThen(discardDisabledInbox)))
  return {
    transaction: sql.withTransaction,
    pendingChannels: () =>
      sql<{
        messenger: string
        channel_id: string
      }>`select distinct messenger,channel_id from inbox_pending`,
    pendingMessages: (messenger: string, channel: string) =>
      sql<{
        rowid: number
        date: string
        location: string
        url: string
        text: string
        author: string
        message_id: string
      }>`select rowid,* from inbox_pending where messenger=${messenger} and channel_id=${channel} order by rowid limit 100`,
    saveBatch: ({
      messenger,
      channel,
      location,
      url,
      count,
      firstDate,
      lastDate,
      summary,
      data,
      now,
    }: {
      messenger: string
      channel: string
      location: string
      url: string
      count: number
      firstDate: string
      lastDate: string
      summary: string
      data: string
      now: number
    }) =>
      sql<{
        id: number
      }>`insert into inbox_batches(messenger,channel_id,location,url,message_count,first_date,last_date,summary,messages,created_at) values(${messenger},${channel},${location},${url},${count},${firstDate},${lastDate},${summary},${data},${now}) returning id`,
    clearBatch: (messenger: string, channel: string, last: number) =>
      sql`delete from inbox_pending where messenger=${messenger} and channel_id=${channel} and rowid<=${last}`,
    advance: (next: number, id: string, previous: number) =>
      sql`update schedules set next_due=${next} where 's'||id=${id} and next_due=${previous} returning id`,
    finish: (id: string, previous: number) =>
      sql`delete from schedules where 's'||id=${id} and next_due=${previous} returning id`,
    expire: (now: number) => sql`delete from watches where until<=${now}`,
    schedules: () =>
      sql<ScheduleItem>`select 's'||id id,text,case when cron is null then 'at' else 'cron' end kind,coalesce(cron,at) as "when",timezone,next_due nextDue,null target from schedules order by next_due`,
    checkin: () =>
      sql<{
        every: number
        days: string
        startHour: number
        endHour: number
        discordInbox: number
      }>`select every,days,start_hour startHour,end_hour endHour,discord_inbox discordInbox from checkin`,
    watches: () => sql<WatchItem>`select 'w'||id id,text,until,null target from watches`,
    schedule: ({
      text,
      at,
      cron,
      zone,
      due,
    }: {
      text: string
      at: string | null
      cron: string | null
      zone: string
      due: number
    }) =>
      sql`insert into schedules(text,at,cron,timezone,next_due) values(${text},${at},${cron},${zone},${due})`,
    unschedule: (id: string) => sql`delete from schedules where 's'||id=${id}`,
    watch: (text: string, until: number | null) =>
      sql`insert into watches(text,until) values(${text},${until})`,
    unwatch: (id: string) => sql`delete from watches where 'w'||id=${id}`,
    setCheckin: ({
      every,
      days,
      startHour,
      endHour,
      enabled,
    }: {
      every: number
      days: string
      startHour: number
      endHour: number
      enabled: number
    }) =>
      configure(
        sql`insert or replace into checkin values(1,${every},${days},${startHour},${endHour},${enabled})`,
      ),
    clearCheckin: () => configure(sql`delete from checkin`),
  }
})
export class AutomationStore extends Context.Service<
  AutomationStore,
  Effect.Success<typeof repository>
>()('@blob-1/storage/sqlite/automation/AutomationStore') {}
export const AutomationStoreLive = Layer.effect(AutomationStore, repository)
