import {
  type RequestPayload,
  Weekday,
  type ScheduleOccurrence,
  type CheckinConfig,
} from '@blob-1/contracts'
import { Cron, DateTime, Effect, Option, Schema } from 'effect'
import { AutomationStore } from '@blob-1/storage/automation'
import { timezone } from '@blob-1/storage'
import { now, problem, ok } from '@blob-1/shared'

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
  const db = yield* AutomationStore
  return yield* db.schedules()
})
export const calendar = Effect.gen(function* () {
  const db = yield* AutomationStore
  const zone = yield* timezone
  const [c] = yield* db.checkin()
  const checkin = c
    ? {
        ...c,
        days: yield* decodeDays(c.days.split(',').filter(Boolean)),
        discordInbox: !!c.discordInbox,
      }
    : null
  const watches = yield* db.watches()
  return {
    timezone: zone,
    schedules: yield* schedules,
    watches,
    checkin,
    nextCheckin: checkin ? nextCheckin(checkin, zone, yield* now) : null,
  }
})
export const scheduleOperations = Effect.gen(function* () {
  const db = yield* AutomationStore
  return {
    schedulesGet: () => calendar,
    schedulesAdd: Effect.fn('Schedule.schedulesAdd')(function* (
      p: RequestPayload<'schedules.add'>,
    ) {
      if (!p.text.trim()) return yield* problem('Task cannot be empty')
      const zone = p.timezone || (yield* timezone)
      yield* DateTime.zoneMakeNamedEffect(zone)
      const due =
        p.kind === 'cron'
          ? yield* nextCron(p.when, zone, yield* now)
          : yield* localTime(p.when, zone)
      yield* db.schedule({
        text: p.text,
        at: p.kind === 'at' ? p.when : null,
        cron: p.kind === 'cron' ? p.when : null,
        zone,
        due,
      })
      return ok
    }),
    schedulesOccurrences: Effect.fn('Schedule.schedulesOccurrences')(function* ({
      from,
      to,
    }: RequestPayload<'schedules.occurrences'>) {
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
    schedulesRemove: (p: RequestPayload<'schedules.remove'>) =>
      db.unschedule(p.id).pipe(Effect.as(ok)),
    watchesAdd: Effect.fn('Schedule.watchesAdd')(function* (p: RequestPayload<'watches.add'>) {
      if (!p.text.trim()) return yield* problem('Watch cannot be empty')
      const until = p.until ? yield* localTime(p.until, yield* timezone) : null
      yield* db.watch(p.text, until)
      return ok
    }),
    watchesRemove: (p: RequestPayload<'watches.remove'>) => db.unwatch(p.id).pipe(Effect.as(ok)),
    checkinSet: (p: RequestPayload<'checkin.set'>) =>
      db
        .setCheckin({
          every: p.every,
          days: p.days.join(','),
          startHour: p.startHour,
          endHour: p.endHour,
          enabled: Number(p.discordInbox),
        })
        .pipe(Effect.as(ok)),
    checkinClear: () => db.clearCheckin().pipe(Effect.as(ok)),
  }
})
