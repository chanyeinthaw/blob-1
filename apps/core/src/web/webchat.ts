import { applyWorkspace } from './workspace.ts'
import { resolveMiniApp } from '../extensions/appRoutes.ts'
import { Effect, Predicate, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { appKv } from '../storage/appKv.ts'
import type { FunctionRouter } from '../extensions/functions.ts'
import { Surface, type ChatMessage, type RequestPayload } from '@blob-1/contracts'
import { changed, now, problem } from '../shared/services.ts'
import { json, stringList } from '../shared/encoding.ts'
import { str } from '../harness/arguments.ts'
import { expandShares } from '../security/secrets.ts'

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
  const sql = yield* SqlClient.SqlClient
  const id = yield* sql.withTransaction(
    Effect.gen(function* () {
      const [row] = yield* sql<{
        id: number
      }>`insert into web_messages(bot,text,created_at) values(${Number(bot)},${bot ? yield* expandShares(body) : body},${yield* now}) returning id`
      if (!row) return yield* problem('Failed to save message')
      if (images.length) yield* sql`insert into web_images values(${row.id},${yield* json(images)})`
      if (ui)
        yield* sql`insert into web_surfaces values(${row.id},${yield* json(ui)},${content ?? null})`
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
  if (Array.from(text).length > 300)
    return yield* problem(
      'Text exceeds 300 characters. Shorten the reply or put details in OpenUI.',
    )
  if (hasFiles(p.files)) return yield* problem('Web chat cannot send files')
  const requested = p.ui === undefined ? undefined : yield* decodeUi(p.ui)
  const ui = requested?.component === 'MiniApp' ? yield* resolveMiniApp(requested) : requested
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
const surface = Effect.fn('WebChat.surface')(function* (id: number, includeContent: boolean) {
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* sql<{
    content: string
    descriptor: string
  }>`select case when ${Number(includeContent)} then content else '' end as content,descriptor from web_surfaces where message_id=${id} and content is not null`
  if (!row) return yield* problem('Surface unavailable', 404)
  const ui = yield* storedUi(row.descriptor)
  if (ui.component !== 'OpenUI') return yield* problem('Expected OpenUI')
  return { content: row.content, storage: ui.storage ?? 'surface:' + id }
})
export const surfaceContent = (id: number) => surface(id, true)
export const invokeSurface = Effect.fn('WebChat.invoke')(function* (
  functions: FunctionRouter,
  p: RequestPayload<'chat.invoke'>,
) {
  const { storage } = yield* surface(p.id, false)
  if (p.method === 'query' || p.method === 'mutation')
    return yield* functions.invoke(p.args, { type: 'ui', id: p.id }, p.method)
  return yield* appKv({ ...p.args, namespace: storage, action: p.method.slice(3) })
})
export const webHistory = Effect.fn('webHistory')(function* (
  before = Number.MAX_SAFE_INTEGER,
  limit = 50,
) {
  const sql = yield* SqlClient.SqlClient
  const size = Math.max(1, Math.min(limit, 200))
  const rows = yield* sql<
    Omit<ChatMessage, 'bot' | 'ui'> & {
      bot: number
      names: string | null
      descriptor: string | null
    }
  >`select id,bot,text,created_at createdAt,descriptor,names from web_messages left join web_surfaces on web_surfaces.message_id=id left join web_images on web_images.message_id=id where id<${before} order by id desc limit ${size + 1}`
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
