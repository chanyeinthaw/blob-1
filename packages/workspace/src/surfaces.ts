import { Effect, Predicate, Schema } from 'effect'
import { Surface } from '@blob-1/contracts'
import { WorkspaceStore } from '@blob-1/storage/workspace'
import { problem } from '@blob-1/shared'
import { json } from '@blob-1/shared/encoding'

const decodeUi = Schema.decodeUnknownEffect(Surface)
export const storedUi = Schema.decodeUnknownEffect(Schema.fromJsonString(Surface))
const object = Schema.is(Schema.JsonObject)
export const messageSummary = <T>(name: string, params: T) => {
  if (!object(params) || (name !== 'send' && name !== 'notify')) return params
  const surface = params.ui
  if (!object(surface)) return params
  const ui = {
    component: surface.component,
    title: surface.title,
    storage: surface.storage,
  }
  return { ...params, ui }
}

const openUiContent = Effect.fn('Workspace.openUiContent')(function* (ui: Schema.Json | undefined) {
  if (!object(ui) || !Predicate.isString(ui.content) || !ui.content.trim())
    return yield* problem('OpenUI requires content')
  return ui.content
})

export const prepareSurface = Effect.fn('Workspace.prepare')(function* (value: Schema.Json) {
  const ui = yield* decodeUi(value)
  const content = yield* openUiContent(value)
  const descriptor = yield* json(ui)
  return {
    attach: (id: number) =>
      WorkspaceStore.pipe(Effect.flatMap(db => db.attachSurface(id, descriptor, content))),
  }
})
export type PreparedSurface = Effect.Success<ReturnType<typeof prepareSurface>>

export const surface = Effect.fn('Workspace.surface')(function* (
  id: number,
  includeContent: boolean,
) {
  const db = yield* WorkspaceStore
  const [row] = yield* db.surface(Number(includeContent), id)
  if (!row) return yield* problem('Surface unavailable', 404)
  const ui = yield* storedUi(row.descriptor)
  if (ui.component !== 'OpenUI') return yield* problem('Expected OpenUI')
  return { content: row.content, storage: ui.storage ?? 'surface:' + id }
})
export const surfaceContent = (id: number) => surface(id, true)
