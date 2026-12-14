import { applyWorkspace } from './workspace.ts'
import { MiniAppHost } from './miniAppHost.ts'
import { Effect, Predicate, Schema } from 'effect'
import { MessengerStore } from '@blob-1/storage/messenger'
import { Surface } from '@blob-1/contracts'
import { changed, now, problem } from '@blob-1/shared'
import { json, stringList } from '@blob-1/shared/encoding'
import { str } from '@blob-1/shared/arguments'
import { expandShares } from '@blob-1/secrets'

const decodeUi = Schema.decodeUnknownEffect(Surface)
const storedUi = Schema.decodeUnknownEffect(Schema.fromJsonString(Surface))
const object = Schema.is(Schema.JsonObject)
export const messageSummary = <T>(name: string, params: T) => {
  if (!object(params)) return params
  if (name !== 'workspace' && name !== 'send') return params
  const surface = params.ui
  const summary = name === 'workspace' ? { ...params, content: undefined } : params
  if (!object(surface)) return summary
  const ui = {
    component: surface.component,
    id: surface.id,
    params: surface.params,
    title: surface.title,
    storage: surface.storage,
    display: surface.display,
    enabled: surface.enabled,
  }
  return { ...summary, ui }
}

export const webMessage = Effect.fn('webMessage')(function* (
  body: string,
  bot = true,
  ui?: Surface,
  content?: string,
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
      if (ui) yield* db.attachSurface(row.id, yield* json(ui), content ?? null)
      return row.id
    }),
  )
  yield* changed('chat')
  return id
})
const openUiContent = Effect.fn('WebChat.openUiContent')(function* (ui: Schema.Json | undefined) {
  if (!object(ui) || !Predicate.isString(ui.content) || !ui.content.trim())
    return yield* problem('OpenUI requires content')
  return ui.content
})
const opensTab = (ui: Surface | undefined) =>
  ui && (ui.component !== 'OpenUI' || ui.display === 'tab' || ui.display === 'window')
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
  const requested = p.ui === undefined ? undefined : yield* decodeUi(p.ui)
  const ui =
    requested?.component === 'MiniApp' ? yield* (yield* MiniAppHost).resolve(requested) : requested
  const content = ui?.component === 'OpenUI' ? yield* openUiContent(p.ui) : undefined
  const id = yield* webMessage(text, true, ui, content)
  const notification = homeText(p, text)
  if (notification) yield* notifyHome(id, notification)
  if (opensTab(ui)) {
    const state = yield* applyWorkspace({ action: 'open', message: id })
    yield* changed('workspace')
    return 'Sent m' + id + ' and opened tab ' + state.active
  }
  return 'Sent m' + id
})
export const surface = Effect.fn('WebChat.surface')(function* (
  id: number,
  includeContent: boolean,
) {
  const db = yield* MessengerStore
  const [row] = yield* db.surface(Number(includeContent), id)
  if (!row) return yield* problem('Surface unavailable', 404)
  const ui = yield* storedUi(row.descriptor)
  if (ui.component !== 'OpenUI') return yield* problem('Expected OpenUI')
  return { content: row.content, storage: ui.storage ?? 'surface:' + id }
})
export const surfaceContent = (id: number) => surface(id, true)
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
