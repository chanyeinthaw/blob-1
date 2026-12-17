import { prepareSurface, type PreparedSurface } from '@blob-1/workspace/surfaces'
import { ChatSurface } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { WorkspaceStore } from '@blob-1/storage/workspace'
import { MessengerStore } from '@blob-1/storage/messenger'
import { changed, now, problem } from '@blob-1/shared'
import { json, stringList } from '@blob-1/shared/encoding'
import { str } from '@blob-1/shared/arguments'
import { expandShares, secretRequest } from '@blob-1/secrets'

const chatUi = Schema.decodeUnknownEffect(Schema.fromJsonString(ChatSurface))

const validateGroup = (group: string | null) =>
  group === null || /^[\w-]{1,64}$/.test(group)
    ? Effect.void
    : Effect.fail(problem('Use a group key of up to 64 letters, digits, - or _'))
interface WebMessageOptions {
  readonly bot?: boolean
  readonly ui?: PreparedSurface | undefined
  readonly images?: readonly string[]
  readonly group?: string | null
}
export const webMessage = Effect.fn('webMessage')(function* (
  body: string,
  { bot = true, ui, images = [], group = null }: WebMessageOptions = {},
) {
  yield* validateGroup(group)
  if ((!body.trim() && !ui && !images.length) || Array.from(body).length > 20000)
    return yield* problem('Supply text up to 20000 characters, images or a UI')
  const db = yield* MessengerStore
  const id = yield* db.transaction(
    Effect.gen(function* () {
      const [row] = yield* db.saveMessage(
        Number(bot),
        bot ? yield* expandShares(body) : body,
        yield* now,
        group,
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
export const secretForm = Effect.fn('WebChat.secretForm')(function* (name: string, label: string) {
  const { id: request } = yield* secretRequest(name, label)
  const descriptor = yield* json({
    component: 'SecretRequest',
    request,
    name,
    label,
  } satisfies ChatSurface)
  const db = yield* WorkspaceStore
  const id = yield* webMessage('', {
    ui: {
      attach: message => db.attachSurface(message, descriptor, null),
      open: () => Effect.undefined,
    },
  })
  return 'Posted secret form m' + id + '. An event follows when the user submits it.'
})
const homeText = (p: Schema.JsonObject, text: string) =>
  p.to === 'home' && !p.reply && text.trim()
    ? text.replace(/\[share:[\w-]+\]/g, '[private]')
    : undefined

const mentionList = Schema.is(Schema.Array(Schema.String))
const hasFiles = (files: Schema.Json | undefined) => Array.isArray(files) && files.length > 0
export const sendMessage = Effect.fn('WebChat.send')(function* (
  p: Schema.JsonObject,
  notifyHome: (message: number, text: string, mention: readonly string[]) => Effect.Effect<void>,
) {
  const text = str(p, 'text')
  if (hasFiles(p.files)) return yield* problem('Web chat cannot send files')
  const ui = p.ui === undefined ? undefined : yield* prepareSurface(p.ui)
  const id = yield* webMessage(text, { ui, group: p.group === undefined ? null : str(p, 'group') })
  const notification = homeText(p, text)
  if (notification) yield* notifyHome(id, notification, mentionList(p.mention) ? p.mention : [])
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
      ({ id, bot, text, createdAt, group, descriptor, names }) =>
        Effect.gen(function* () {
          const message = {
            id,
            text,
            createdAt,
            group,
            bot: !!bot,
            images: names ? yield* stringList(names) : [],
          }
          if (!descriptor) return message
          return {
            ...message,
            ui: yield* chatUi(descriptor),
          }
        }),
    ),
    hasMore: rows.length > size,
  }
})
