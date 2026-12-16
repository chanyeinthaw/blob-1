import { DateTime, Effect, Option, Schema } from 'effect'
import { now, problem } from '@blob-1/shared'
import { str } from '@blob-1/shared/arguments'
import { escape, json } from '@blob-1/shared/encoding'
import { pinnedStore } from '@blob-1/storage/pinned'

const iso = (seconds: number) => DateTime.formatIso(DateTime.makeUnsafe(seconds * 1000))
const ids = Schema.is(Schema.Array(Schema.Int))

const expiry = Effect.fn('Pin.expiry')(function* (raw: string) {
  if (!raw) return null
  const dt = DateTime.make(raw)
  if (!/(Z|[+-]\d\d:\d\d)$/.test(raw) || Option.isNone(dt))
    return yield* problem('Use an ISO timestamp with a UTC offset')
  const until = DateTime.toEpochSeconds(dt.value)
  if (until <= (yield* now)) return yield* problem('Expiration must be in the future')
  return until
})

export const pin = Effect.fn('Pin.tool')(function* (p: Schema.JsonObject) {
  const db = yield* pinnedStore
  if (p.action === 'list') return yield* json(yield* db.active)
  if (p.action === 'remove') {
    if (!ids(p.ids) || !p.ids.length) return yield* problem('Provide the pin IDs to remove')
    return yield* json({ removed: (yield* db.remove(p.ids)).map(r => r.id) })
  }
  if (p.action !== 'add') return yield* problem('Unknown pin action')
  const text = str(p, 'text').trim()
  if (!text) return yield* problem('Provide the instruction text')
  const [added] = yield* db.add(text, yield* expiry(str(p, 'until')))
  return yield* json(added)
})

export const pinnedContext = Effect.gen(function* () {
  const pins = yield* (yield* pinnedStore).active
  if (!pins.length) return ''
  const rows = pins.map(
    p => `<pin id="${p.id}"${p.until ? ` until="${iso(p.until)}"` : ''}>${escape(p.text)}</pin>`,
  )
  return ['<pinned>', ...rows, '</pinned>'].join('\n')
})
