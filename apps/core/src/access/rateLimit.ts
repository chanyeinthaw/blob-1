import { Clock, Effect } from 'effect'

interface Bucket {
  readonly resetAt: number
  count: number
}

export const createRateLimiter = (limit: number, windowMs: number) => {
  const buckets = new Map<string, Bucket>()
  return {
    allow: (key: string) =>
      Clock.currentTimeMillis.pipe(
        Effect.map(now => {
          for (const [bucketKey, bucket] of buckets) {
            if (bucket.resetAt <= now) buckets.delete(bucketKey)
          }
          const current = buckets.get(key)
          if (current === undefined) {
            buckets.set(key, { resetAt: now + windowMs, count: 1 })
            return true
          }
          if (current.count >= limit) return false
          current.count += 1
          return true
        }),
      ),
  }
}
