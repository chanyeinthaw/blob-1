import { Cron, DateTime, Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import {
  Weekday,
  type ScheduleOccurrence,
  type ScheduleItem,
  type WatchItem,
  type CheckinConfig,
} from '@blob-1/contracts'
import { timezone } from '../storage/settings.ts'
import { now, problem } from '../shared/services.ts'
import { ok, rpc } from '../web/rpc.ts'

const daysOfWeek = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
const decodeDays = Schema.decodeUnknownEffect(Schema.Array(Weekday))
export const nextCheckin = (c: CheckinConfig, zone: string, after: number) => {
  const step = Math.max(300, c.every)
  let ts = (Math.floor(after / step) + 1) * step
  for (let i = 0; i < 2048; i++, ts += step) {
    const parts = DateTime.toParts(DateTime.makeZonedUnsafe(ts * 1000, { timeZone: zone }))
    const day = daysOfWeek[parts.weekDay]
    if (day && c.days.includes(day) && parts.hour >= c.startHour && parts.hour < c.endHour)
      return ts
  }
  return null
}
const localTime = Effect.fn('localTime')(function* (when: string, timeZone: string) {
  const dt = DateTime.makeZoned(when + 'Z', {
    timeZone,
    adjustForTimeZone: true,
    disambiguation: 'earlier',
  })
  if (Option.isNone(dt) || !DateTime.formatIsoOffset(dt.value).startsWith(when))
    return yield* problem('Invalid local time')
  return DateTime.toEpochSeconds(dt.value)
})
export const nextCron = Effect.fn('nextCron')(function* (
  when: string,
  zone: string,
  after: number,
) {
  const cron = yield* Effect.fromResult(Cron.parse(when, zone))
  return yield* Effect.try({
    try: () => Cron.next(cron, after * 1000).getTime() / 1000,
    catch: () => problem('No upcoming occurrence'),
  })
})
const schedules = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return yield* sql<ScheduleItem>`select 's'||id id,text,case when cron is null then 'at' else 'cron' end kind,coalesce(cron,at) as "when",timezone,next_due nextDue,null target from schedules order by next_due`
})
export const calendar = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const zone = yield* timezone
  const [c] = yield* sql<{
    every: number
    days: string
    startHour: number
    endHour: number
    discordInbox: number
  }>`select every,days,start_hour startHour,end_hour endHour,discord_inbox discordInbox from checkin`
  const checkin = c
    ? {
        ...c,
        days: yield* decodeDays(c.days.split(',').filter(Boolean)),
        discordInbox: !!c.discordInbox,
      }
    : null
  const watches = yield* sql<WatchItem>`select 'w'||id id,text,until,null target from watches`
  return {
    timezone: zone,
    schedules: yield* schedules,
    watches,
    checkin,
    nextCheckin: checkin ? nextCheckin(checkin, zone, yield* now) : null,
  }
})
export const scheduleRoutes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return [
    rpc('schedules.get', () => calendar),
    rpc('schedules.add', p =>
      Effect.gen(function* () {
        if (!p.text.trim()) return yield* problem('Task cannot be empty')
        const zone = p.timezone || (yield* timezone)
        yield* DateTime.zoneMakeNamedEffect(zone)
        const due =
          p.kind === 'cron'
            ? yield* nextCron(p.when, zone, yield* now)
            : yield* localTime(p.when, zone)
        yield* sql`insert into schedules(text,at,cron,timezone,next_due) values(${p.text},${p.kind === 'at' ? p.when : null},${p.kind === 'cron' ? p.when : null},${zone},${due})`
        return ok
      }),
    ),
    rpc('schedules.occurrences', ({ from, to }) =>
      Effect.gen(function* () {
        const occurrences: ScheduleOccurrence[] = []
        for (const s of yield* schedules) {
          let at = s.kind === 'cron' ? yield* nextCron(s.when, s.timezone, from - 1) : s.nextDue
          for (let i = 0; i < 200 && at >= from && at <= to; i++) {
            occurrences.push({ at, scheduleId: s.id })
            if (s.kind === 'at') break
            at = yield* nextCron(s.when, s.timezone, at)
          }
        }
        return {
          occurrences: occurrences.toSorted(
            (a, b) => a.at - b.at || a.scheduleId.localeCompare(b.scheduleId),
          ),
          nextCursor: null,
        }
      }),
    ),
    rpc('schedules.remove', p =>
      sql`delete from schedules where 's'||id=${p.id}`.pipe(Effect.as(ok)),
    ),
    rpc('watches.add', p =>
      Effect.gen(function* () {
        if (!p.text.trim()) return yield* problem('Watch cannot be empty')
        const until = p.until ? yield* localTime(p.until, yield* timezone) : null
        yield* sql`insert into watches(text,until) values(${p.text},${until})`
        return ok
      }),
    ),
    rpc('watches.remove', p => sql`delete from watches where 'w'||id=${p.id}`.pipe(Effect.as(ok))),
    rpc('checkin.set', p =>
      sql`insert or replace into checkin values(1,${p.every},${p.days.join(',')},${p.startHour},${p.endHour},${Number(p.discordInbox)})`.pipe(
        Effect.as(ok),
      ),
    ),
    rpc('checkin.clear', () => sql`delete from checkin`.pipe(Effect.as(ok))),
  ] as const
})
