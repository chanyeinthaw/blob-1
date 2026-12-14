import { prepareSurface, storedUi, type PreparedSurface } from '@blob-1/workspace/surfaces'
import { Effect, type Schema } from 'effect'
import { MessengerStore } from '@blob-1/storage/messenger'
import { changed, now, problem } from '@blob-1/shared'
import { json, stringList } from '@blob-1/shared/encoding'
import { str } from '@blob-1/shared/arguments'
import { expandShares } from '@blob-1/secrets'

export const webMessage = Effect.fn('webMessage')(function* (
  body: string,
  bot = true,
  ui?: PreparedSurface,
  images: readonly string[] = [],
) {
  if ((!body.trim() && !ui && !images.length) || Array.from(body).length > 20000)
    return yield* problem('Supply text up to 20000 characters, images or a UI')
  const db = yield* MessengerStore
  const id = yield* db.transaction(
    Effect.gen(function* () {
      const [row] = yield* db.saveMessage(
        Number(bot),
        bot ? yield* expandShares(body) : body,
        yield* now,
      )
      if (!row) return yield* problem('Failed to save message')
      if (images.length) yield* db.attachImages(row.id, yield* json(images))
      if (ui) yield* ui.attach(row.id)
      return row.id
    }),
  )
  yield* changed('chat')
  return id
})
const homeText = (p: Schema.JsonObject, text: string) =>
  p.to === 'home' && !p.reply && text.trim()
    ? text.replace(/\[share:[\w-]+\]/g, '[private]')
    : undefined

const hasFiles = (files: Schema.Json | undefined) => Array.isArray(files) && files.length > 0
export const sendMessage = Effect.fn('WebChat.send')(function* (
  p: Schema.JsonObject,
  notifyHome: (message: number, text: string) => Effect.Effect<void>,
) {
  const text = str(p, 'text')
  if (hasFiles(p.files)) return yield* problem('Web chat cannot send files')
  const ui = p.ui === undefined ? undefined : yield* prepareSurface(p.ui)
  const id = yield* webMessage(text, true, ui)
  const notification = homeText(p, text)
  if (notification) yield* notifyHome(id, notification)
  const tab = ui ? yield* ui.open(id) : null
  return 'Sent m' + id + (tab ? ' and opened tab ' + tab : '')
})
export const webHistory = Effect.fn('webHistory')(function* (
  before = Number.MAX_SAFE_INTEGER,
  limit = 50,
) {
  const db = yield* MessengerStore
  const size = Math.max(1, Math.min(limit, 200))
  const rows = yield* db.history(before, size + 1)
  return {
    messages: yield* Effect.forEach(
      rows.slice(0, size).toReversed(),
      ({ id, bot, text, createdAt, descriptor, names }) =>
        Effect.gen(function* () {
          const message = {
            id,
            text,
            createdAt,
            bot: !!bot,
            images: names ? yield* stringList(names) : [],
          }
          if (!descriptor) return message
          return {
            ...message,
            ui: yield* storedUi(descriptor),
          }
        }),
    ),
    hasMore: rows.length > size,
  }
})
