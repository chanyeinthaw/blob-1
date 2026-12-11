import { nextCron } from './cron.ts'
import type { Schedule } from './store.ts'
import { instantFromUnixSeconds, unixSecondsFloor } from './time.ts'

export const occurrences = (schedule: Schedule, start: number, end: number, limit: number) => {
  if (end < start || limit === 0) return []
  if (schedule.at !== null) {
    return schedule.nextDue >= start && schedule.nextDue <= end ? [schedule.nextDue] : []
  }
  if (schedule.cron === null) return []

  let cursor
  try {
    cursor = instantFromUnixSeconds(BigInt(start) - 1n)
  } catch {
    return []
  }
  const output: Array<number> = []
  while (output.length < limit) {
    let next
    try {
      next = nextCron(schedule.cron, schedule.timezone, cursor)
    } catch {
      break
    }
    const seconds = unixSecondsFloor(next.epochNanoseconds)
    if (seconds > BigInt(end)) break
    output.push(Number(seconds))
    cursor = next
  }
  return output
}
