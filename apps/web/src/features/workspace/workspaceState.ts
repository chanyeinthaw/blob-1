import { request } from '@blob-1/client/api'
import type { Surface, BuiltinSurface, WorkspaceState, WorkspaceCommand } from '@blob-1/contracts'
import { Atom } from 'effect/reactivity'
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

export const generatedAtom = Atom.family((id: number) =>
  AppRuntime.atom(request('chat.surface', { id })),
)
export const draftAtom = Atom.make('')
export const workspaceAtom = AppRuntime.atom(request('workspace.get', {}))
export const applyAtom = AppRuntime.fn((command: WorkspaceCommand) =>
  request('workspace.apply', command),
)
interface WorkspaceActions {
  state: WorkspaceState
  apply: (command: WorkspaceCommand) => void
  open: (ui: Surface, message?: number) => void
}
export const WorkspaceContext = createContext<WorkspaceActions | null>(null)
export function useWorkspace() {
  const value = useContext(WorkspaceContext)
  if (!value) throw new Error('Workspace unavailable')
  return value
}
