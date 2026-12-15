import { request } from '@blob-1/client/api'
import type {
  Panel,
  Surface,
  BuiltinSurface,
  WorkspaceState,
  WorkspaceCommand,
} from '@blob-1/contracts'
import { AsyncResult, Atom } from 'effect/reactivity'
import {
  Activity,
  LayoutGrid,
  AppWindow,
  CalendarClock,
  ChartNoAxesColumn,
  Cpu,
  DatabaseBackup,
  KeyRound,
  Plug,
  SlidersHorizontal,
  Sparkles,
  type LucideIcon,
} from 'lucide-react'
import { createContext, useContext } from 'react'
import { AppRuntime } from '~/lib/runtime'

export const catalog = {
  Launchpad: ['Apps', LayoutGrid],
  Providers: ['Providers', Plug],
  ModelCatalog: ['Models', Cpu],
  ModelRoles: ['Model roles', SlidersHorizontal],
  General: ['General', SlidersHorizontal],
  Schedules: ['Schedules', CalendarClock],
  Skills: ['Skills', Sparkles],
  Secrets: ['Secrets', KeyRound],
  Extensions: ['Task Manager', Activity],
  MCP: ['MCP', Plug],
  Backups: ['Backups', DatabaseBackup],
} satisfies Record<BuiltinSurface, [string, LucideIcon]>

export function surfaceInfo(ui: Surface) {
  if (ui.component === 'MiniApp') return { label: ui.title ?? ui.id, Icon: AppWindow }
  if (ui.component === 'OpenUI') return { label: ui.title, Icon: ChartNoAxesColumn }
  const [label, Icon] = catalog[ui.component]
  return { label, Icon }
}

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

const samePanel = (a: Panel, b: Panel) =>
  a === b ||
  (a.id === b.id && a.message === b.message && JSON.stringify(a.ui) === JSON.stringify(b.ui))

const withoutPanels = (state: WorkspaceState, panels: readonly Panel[]): WorkspaceState => {
  const active = panels.find(p => p.id === state.active) ?? panels.at(-1)
  return { panels, active: active?.id ?? null }
}

const closePanels = (
  state: WorkspaceState,
  tab: Panel,
  scope: WorkspaceCommand['scope'],
): WorkspaceState => {
  switch (scope) {
    case 'others':
      return withoutPanels(state, [tab])
    case 'right':
      return withoutPanels(state, state.panels.slice(0, state.panels.indexOf(tab) + 1))
    case 'all':
      return withoutPanels(state, [])
    default:
      return withoutPanels(
        state,
        state.panels.filter(panel => panel !== tab),
      )
  }
}

const reorderPanels = (
  state: WorkspaceState,
  order: readonly string[] | undefined,
): WorkspaceState => {
  if (!order?.length) return state
  const picked: Panel[] = []
  for (const id of order) {
    const item = state.panels.find(panel => panel.id === id)
    if (!item || picked.includes(item)) return state
    picked.push(item)
  }
  const ordered = [...picked, ...state.panels.filter(item => !picked.includes(item))]
  if (ordered.every((panel, index) => panel === state.panels[index])) return state
  return { ...state, panels: ordered }
}

const openOptimistic = (state: WorkspaceState, command: WorkspaceCommand): WorkspaceState => {
  if (!command.ui) return state
  const message = command.message ?? 0
  const panel: Panel = { id: panelId(command.ui, message), ui: command.ui, message }
  const existing = state.panels.find(item => item.id === panel.id)
  if (existing && samePanel(existing, panel)) {
    return state.active === panel.id ? state : { ...state, active: panel.id }
  }
  const panels = existing
    ? state.panels.map(item => (item.id === panel.id ? panel : item))
    : [...state.panels, panel]
  return { panels, active: panel.id }
}

/** Applies a workspace command locally so tab switches, opens, closes, and sorts render immediately. */
export function reduceWorkspace(state: WorkspaceState, command: WorkspaceCommand): WorkspaceState {
  if (command.action === 'reorder') return reorderPanels(state, command.order)
  if (command.action === 'open') {
    const opened = openOptimistic(state, command)
    return command.order ? reorderPanels(opened, command.order) : opened
  }
  const existing = state.panels.find(panel => panel.id === command.id)
  if (!existing) return state
  if (command.action === 'focus') {
    return state.active === existing.id ? state : { ...state, active: existing.id }
  }
  if (command.action === 'close') return closePanels(state, existing, command.scope)
  if (!command.title || existing.ui.component !== 'MiniApp') return state
  if (existing.ui.title === command.title) return state
  const renamed: Panel = { ...existing, ui: { ...existing.ui, title: command.title } }
  return { ...state, panels: state.panels.map(item => (item === existing ? renamed : item)) }
}

/** Merges server workspace state while preserving unchanged Panel references for React memoization. */
export function reconcileWorkspace(
  current: WorkspaceState | null,
  incoming: WorkspaceState,
): WorkspaceState {
  if (!current) return incoming
  const byId = new Map(current.panels.map(panel => [panel.id, panel]))
  const panels = incoming.panels.map(panel => {
    const prev = byId.get(panel.id)
    return prev && samePanel(prev, panel) ? prev : panel
  })
  const sameOrder =
    panels.length === current.panels.length &&
    panels.every((panel, index) => panel === current.panels[index])
  if (sameOrder && incoming.active === current.active) return current
  return { active: incoming.active, panels: sameOrder ? current.panels : panels }
}

const emptyPanels: readonly Panel[] = []

export const generatedAtom = Atom.family((id: number) =>
  AppRuntime.atom(request('chat.surface', { id })),
)
export const draftAtom = Atom.make('')
export const workspaceAtom = AppRuntime.atom(request('workspace.get', {})).pipe(Atom.keepAlive)
export const applyAtom = AppRuntime.fn((command: WorkspaceCommand) =>
  request('workspace.apply', command),
)
export const workspaceOverrideAtom = Atom.make<WorkspaceState | null>(null).pipe(Atom.keepAlive)
export const liveWorkspaceAtom = Atom.make(get => {
  const override = get(workspaceOverrideAtom)
  if (override) return override
  const fetched = get(workspaceAtom)
  return AsyncResult.isSuccess(fetched) ? fetched.value : null
})
export const panelsAtom = Atom.map(liveWorkspaceAtom, s => s?.panels ?? emptyPanels)
export const activePanelIdAtom = Atom.map(liveWorkspaceAtom, s => s?.active ?? null)
export const hasPanelsAtom = Atom.map(panelsAtom, panels => panels.length > 0)
/** Below 1024px, chat and the open tabs are separate full screens; this picks which one shows. */
export const mobileScreenAtom = Atom.make<'chat' | 'tabs'>('chat').pipe(Atom.keepAlive)
export const isPanelActiveAtom = Atom.family((id: string) =>
  Atom.map(activePanelIdAtom, active => active === id),
)
export const isMessageOpenAtom = Atom.family((messageId: number) =>
  Atom.map(panelsAtom, panels => panels.some(panel => panel.message === messageId)),
)

interface WorkspaceActions {
  readonly apply: (command: WorkspaceCommand) => void
  readonly open: (ui: Surface, message?: number) => void
}
export const WorkspaceContext = createContext<WorkspaceActions | null>(null)
export function useWorkspace() {
  const value = useContext(WorkspaceContext)
  if (!value) throw new Error('Workspace unavailable')
  return value
}
