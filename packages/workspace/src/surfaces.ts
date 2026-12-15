import { Effect, Predicate, Schema } from 'effect'
import { Surface } from '@blob-1/contracts'
import { WorkspaceStore } from '@blob-1/storage/workspace'
import { changed, problem } from '@blob-1/shared'
import { json } from '@blob-1/shared/encoding'
import { resolveMiniApp } from './miniApps.ts'
import { applyWorkspace } from './workspace.ts'
const decodeUi = Schema.decodeUnknownEffect(Surface)
export const storedUi = Schema.decodeUnknownEffect(Schema.fromJsonString(Surface))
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

const openUiContent = Effect.fn('Workspace.openUiContent')(function* (ui: Schema.Json | undefined) {
  if (!object(ui) || !Predicate.isString(ui.content) || !ui.content.trim())
    return yield* problem('OpenUI requires content')
  return ui.content
})
const opensTab = (ui: Surface) =>
  ui.component !== 'OpenUI' || ui.display === 'tab' || ui.display === 'window'

export const prepareSurface = Effect.fn('Workspace.prepare')(function* (value: Schema.Json) {
  const requested = yield* decodeUi(value)
  const ui = requested.component === 'MiniApp' ? yield* resolveMiniApp(requested) : requested
  const content = ui.component === 'OpenUI' ? yield* openUiContent(value) : null
  const descriptor = yield* json(ui)
  return {
    attach: (id: number) =>
      WorkspaceStore.pipe(Effect.flatMap(db => db.attachSurface(id, descriptor, content))),
    open: Effect.fn('Workspace.present')(function* (id: number) {
      if (!opensTab(ui)) return
      const state = yield* applyWorkspace({ action: 'open', message: id })
      yield* changed('workspace')
      return state.active
    }),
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
