import { Effect, Predicate, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { Surface, WorkspaceCommand, WorkspaceState, type Panel } from '@blob-1/contracts'
import { resolveMiniApp } from '../extensions/appRoutes.ts'
import { changed, problem } from '../shared/services.ts'
import { json } from '../shared/encoding.ts'
import { rpc } from './rpc.ts'

const initial: WorkspaceState = { panels: [], active: null }
const decodeState = Schema.decodeUnknownEffect(Schema.fromJsonString(WorkspaceState))
const decodeSurface = Schema.decodeUnknownEffect(Schema.fromJsonString(Surface))
const decodeCommand = Schema.decodeUnknownEffect(WorkspaceCommand)

export const workspace = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* sql<{ state: string }>`select state from live_workspace where id=1`
  if (!row) return initial
  const state = yield* decodeState(row.state)
  const panels = new Map<string, Panel>()
  let active = state.active
  for (const panel of state.panels) {
    const id = panelId(panel.ui, panel.message)
    if (panel.id === state.active) active = id
    if (!panels.has(id) || panel.id === state.active) panels.set(id, { ...panel, id })
  }
  return { panels: [...panels.values()], active }
})

const panelId = (ui: Surface, message: number) => {
  switch (ui.component) {
    case 'OpenUI':
      return 'ui-' + message
    case 'MiniApp':
      return 'app:' + ui.id
    case 'Providers':
    case 'ModelRoles':
      return 'ModelCatalog'
    default:
      return ui.component
  }
}
const openPanel = Effect.fn('workspace.open')(function* (p: WorkspaceCommand) {
  let ui = p.ui
  const message = p.message ?? 0
  if (message) {
    const sql = yield* SqlClient.SqlClient
    const [row] = yield* sql<{
      descriptor: string
    }>`select descriptor from web_surfaces where message_id=${message}`
    if (!row) return yield* problem('Unknown message UI')
    ui = yield* decodeSurface(row.descriptor)
  }
  if (!ui || (ui.component === 'OpenUI' && !message))
    return yield* problem('Supply a built-in, Mini App or message ID from send')
  if (ui.component === 'MiniApp') ui = yield* resolveMiniApp(ui)
  return { id: panelId(ui, message), ui, message }
})

function without(state: WorkspaceState, panels: readonly Panel[]) {
  const active = panels.find(p => p.id === state.active) ?? panels.at(-1)
  return {
    ...state,
    panels,
    active: active?.id ?? null,
  }
}
function closeTabs(state: WorkspaceState, tab: Panel, scope: WorkspaceCommand['scope']) {
  switch (scope) {
    case 'others':
      return without(state, [tab])
    case 'right':
      return without(state, state.panels.slice(0, state.panels.indexOf(tab) + 1))
    case 'all':
      return without(state, [])
    default:
      return without(
        state,
        state.panels.filter(panel => panel !== tab),
      )
  }
}
const changePanel = Effect.fn('workspace.panel')(function* (
  state: WorkspaceState,
  p: WorkspaceCommand,
) {
  const existing = state.panels.find(panel => panel.id === p.id)
  if (p.action === 'open') {
    const panel = yield* openPanel(p)
    const panels = state.panels.some(item => item.id === panel.id)
      ? state.panels.map(item => (item.id === panel.id ? panel : item))
      : [...state.panels, panel]
    return { ...state, panels, active: panel.id }
  }
  if (!existing) return yield* problem('Unknown tab. Inspect the workspace for current IDs.')
  if (p.action === 'close') return closeTabs(state, existing, p.scope)
  if (p.action === 'focus') return { ...state, active: existing.id }
  if (!p.title || existing.ui.component !== 'MiniApp')
    return yield* problem('Expected a Mini App and title')
  const renamed = { ...existing, ui: { ...existing.ui, title: p.title } }
  return { ...state, panels: state.panels.map(item => (item === existing ? renamed : item)) }
})

const arrange = Effect.fn('workspace.arrange')(function* (
  state: WorkspaceState,
  p: WorkspaceCommand,
) {
  const panels: Panel[] = []
  for (const id of p.order ?? []) {
    const item = state.panels.find(panel => panel.id === id)
    if (!item || panels.includes(item)) return yield* problem('Expected distinct open tab IDs')
    panels.push(item)
  }
  const ordered = [...panels, ...state.panels.filter(item => !panels.includes(item))]
  return { ...state, panels: ordered }
})
const mutate = Effect.fn('workspace.mutate')(function* (p: WorkspaceCommand) {
  const state = yield* workspace
  if (p.action === 'reorder' && !p.order?.length) return yield* problem('Provide tab IDs in order')
  const next = p.action === 'reorder' ? state : yield* changePanel(state, p)
  return p.order ? yield* arrange(next, p) : next
})
const save = Effect.fn('workspace.save')(function* (state: WorkspaceState) {
  const sql = yield* SqlClient.SqlClient
  yield* sql`insert or replace into live_workspace(id,state) values(1,${yield* json(state)})`
  return state
})
export const applyWorkspace = Effect.fn('workspace.apply')(function* (p: WorkspaceCommand) {
  const sql = yield* SqlClient.SqlClient
  return yield* sql.withTransaction(mutate(p).pipe(Effect.flatMap(save)))
})
export const closeAppPanels = Effect.fn('workspace.removeApp')(function* (id: string) {
  const sql = yield* SqlClient.SqlClient
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const state = yield* workspace
      const panels = state.panels.filter(({ ui }) => ui.component !== 'MiniApp' || ui.id !== id)
      if (panels.length !== state.panels.length) yield* save(without(state, panels))
    }),
  )
  yield* changed('workspace')
})
const update = Effect.fn('workspace.update')(function* (p: Schema.JsonObject) {
  const sql = yield* SqlClient.SqlClient
  const state = yield* workspace
  const panel = state.panels.find(item => item.id === p.id)
  if (panel?.ui.component !== 'OpenUI' || !Predicate.isString(p.content) || !p.content.trim())
    return yield* problem('Supply an open OpenUI tab ID and content')
  yield* sql`update web_surfaces set content=${p.content} where message_id=${panel.message}`
  yield* changed('surface:' + panel.message)
  return state
})
export const workspaceTool = Effect.fn('workspace.tool')(function* (p: Schema.JsonObject) {
  const state =
    p.action === 'inspect'
      ? yield* workspace
      : p.action === 'update'
        ? yield* update(p)
        : yield* applyWorkspace(yield* decodeCommand(p)).pipe(
            Effect.tap(() => changed('workspace')),
          )
  return yield* json(state)
})
export const workspaceRoutes = [
  rpc('workspace.get', () => workspace),
  rpc('workspace.apply', applyWorkspace),
] as const
