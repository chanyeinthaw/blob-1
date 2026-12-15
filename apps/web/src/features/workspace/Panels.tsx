import type { Panel } from '@blob-1/contracts'
import { useAtomValue } from '@effect/atom-react'
import { Plus } from 'lucide-react'
import { lazy, memo, Suspense, useEffect, useMemo, useState } from 'react'
import { backupsPageAtom } from '~/features/backups/backupsState'
import { skillsPageAtom } from '~/features/bots/skillsState'
import { extensionsPageAtom } from '~/features/extensions/extensionsState'
import { generalPageAtom } from '~/features/general/generalState'
import { mcpPageAtom } from '~/features/mcp/mcpState'
import { schedulesPageAtom } from '~/features/schedules/schedulesState'
import { secretsPageAtom } from '~/features/secrets/secretsState'
import { registry } from '~/lib/registry'
import { ToolbarTarget, ToolbarButton } from '~/components/layout/PanelToolbar'
import { TabStrip } from './TabStrip'
import { AppHostBar } from './AppHostBar'
import { cn } from '~/lib/utils'
import { isPanelActiveAtom, panelsAtom, surfaceInfo, useWorkspace } from './workspaceState'
import { Launchpad } from './Launcher'
import { ModelsPage } from '~/features/models/ModelsPage'
import { MiniApp } from './MiniApp'
const load = {
  Generated: () => import('./Generated'),
  TaskManager: () => import('../extensions/ExtensionsPage'),
  General: () => import('../general/GeneralPage'),
  Schedules: () => import('../schedules/SchedulesPage'),
  Skills: () => import('../bots/BotSkillsPage'),
  Secrets: () => import('../secrets/SecretsPage'),
  MCP: () => import('../mcp/McpPage'),
  Backups: () => import('../backups/BackupsPage'),
}
export const Generated = lazy(() => load.Generated().then(m => ({ default: m.Generated })))
const TaskManager = lazy(() => load.TaskManager().then(m => ({ default: m.ExtensionsPage })))
const pages = {
  General: lazy(() => load.General().then(m => ({ default: m.GeneralPage }))),
  Schedules: lazy(() => load.Schedules().then(m => ({ default: m.SchedulesPage }))),
  Skills: lazy(() => load.Skills().then(m => ({ default: m.SkillsPage }))),
  Secrets: lazy(() => load.Secrets().then(m => ({ default: m.SecretsPage }))),
  MCP: lazy(() => load.MCP().then(m => ({ default: m.McpPage }))),
  Backups: lazy(() => load.Backups().then(m => ({ default: m.BackupsPage }))),
}

/** Fetches every page's code and cached data once the browser is idle, so opening a tab never waits. */
export function usePreloadPages() {
  useEffect(() => {
    const preload = () => {
      for (const page of Object.values(load)) void page()
      registry.get(generalPageAtom)
      registry.get(schedulesPageAtom)
      registry.get(skillsPageAtom)
      registry.get(secretsPageAtom)
      registry.get(mcpPageAtom)
      registry.get(backupsPageAtom)
      registry.get(extensionsPageAtom)
    }
    if ('requestIdleCallback' in window) {
      const handle = window.requestIdleCallback(preload, { timeout: 3000 })
      return () => window.cancelIdleCallback(handle)
    }
    const handle = setTimeout(preload, 200)
    return () => clearTimeout(handle)
  }, [])
}
interface ContentProps {
  readonly data: Panel
}
const Content = memo(function Content({ data }: ContentProps) {
  const { ui, message } = data
  switch (ui.component) {
    case 'Launchpad':
      return <Launchpad />
    case 'MiniApp':
      return <MiniApp ui={ui} panelId={data.id} />
    case 'Extensions':
      return <TaskManager key={ui.extension} filter={ui.extension ?? ''} />
    case 'OpenUI':
      return (
        <div className="min-w-0 flex-1 overflow-auto p-5">
          <Generated id={message} />
        </div>
      )
    case 'Providers':
      return <ModelsPage initialTab="providers" />
    case 'ModelCatalog':
      return <ModelsPage initialTab="models" enabled={ui.enabled} />
    case 'ModelRoles':
      return <ModelsPage initialTab="roles" />
    default: {
      const Page = pages[ui.component]
      return <Page />
    }
  }
})

interface TabProps {
  readonly panel: Panel
}
const TabPage = memo(function TabPage({ panel }: TabProps) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null)
  const active = useAtomValue(isPanelActiveAtom(panel.id))
  return (
    <section
      aria-label={surfaceInfo(panel.ui).label}
      className={cn('min-h-0 min-w-0 flex-1 flex-col', active ? 'flex' : 'hidden')}
    >
      <div
        className="@container/bar flex shrink-0 items-center justify-end gap-1 border-b p-2 empty:hidden"
        ref={setTarget}
      />
      <ToolbarTarget.Provider value={target}>
        <div
          className={cn(
            'flex min-h-0 min-w-0 flex-1 flex-col overflow-auto',
            panel.ui.component === 'Schedules' && '@container/calendar',
          )}
        >
          <Suspense fallback={<p className="p-5 text-muted-foreground">Loading…</p>}>
            <Content key={panel.ui.component + String(panel.message)} data={panel} />
          </Suspense>
        </div>
      </ToolbarTarget.Provider>
    </section>
  )
})
interface PanelsProps {
  readonly className?: string | undefined
}

export function Panels({ className }: PanelsProps) {
  const panels = useAtomValue(panelsAtom)
  const { open } = useWorkspace()
  // Keep panel DOM order independent of tab-strip order so sorting tabs never moves subtrees or reloads Mini App iframes.
  const stablePanels = useMemo(() => panels.toSorted((a, b) => a.id.localeCompare(b.id)), [panels])
  return (
    <div
      className={cn(
        'flex min-h-0 min-w-0 flex-col bg-zinc-950 lg:order-last lg:bg-transparent lg:pt-2 lg:pr-3 lg:pb-4',
        className,
      )}
    >
      <AppHostBar />
      <nav
        aria-label="Open tabs"
        className="z-10 -mb-px hidden shrink-0 items-center gap-1 pl-3 pr-2 lg:flex [&>button]:size-[30px]"
      >
        <TabStrip />
        <ToolbarButton label="Apps" icon={Plus} onClick={() => open({ component: 'Launchpad' })} />
      </nav>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-t-[24px] bg-white pb-[env(safe-area-inset-bottom)] lg:rounded-xl lg:border lg:pb-0 lg:shadow-xs">
        {stablePanels.map(panel => (
          <TabPage key={panel.id} panel={panel} />
        ))}
      </div>
    </div>
  )
}
