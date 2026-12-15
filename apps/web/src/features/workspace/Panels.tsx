import type { Panel } from '@blob-1/contracts'
import { Plus } from 'lucide-react'
import { lazy, memo, Suspense, useState } from 'react'
import { ToolbarTarget, ToolbarButton } from '~/components/layout/PanelToolbar'
import { TabStrip } from './TabStrip'
import { cn } from '~/lib/utils'
import { surfaceInfo, useWorkspace } from './workspaceState'
import { Launchpad } from './Launcher'
import { ModelsPage } from '~/features/models/ModelsPage'
import { MiniApp } from './MiniApp'
export const Generated = lazy(() => import('./Generated').then(m => ({ default: m.Generated })))
const TaskManager = lazy(() =>
  import('../extensions/ExtensionsPage').then(m => ({ default: m.ExtensionsPage })),
)
const pages = {
  General: lazy(() => import('../general/GeneralPage').then(m => ({ default: m.GeneralPage }))),
  Schedules: lazy(() =>
    import('../schedules/SchedulesPage').then(m => ({ default: m.SchedulesPage })),
  ),
  Skills: lazy(() => import('../bots/BotSkillsPage').then(m => ({ default: m.SkillsPage }))),
  Secrets: lazy(() => import('../secrets/SecretsPage').then(m => ({ default: m.SecretsPage }))),
  MCP: lazy(() => import('../mcp/McpPage').then(m => ({ default: m.McpPage }))),
  Backups: lazy(() => import('../backups/BackupsPage').then(m => ({ default: m.BackupsPage }))),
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
function TabPage({ panel }: TabProps) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null)
  const { state } = useWorkspace()
  return (
    <section
      aria-label={surfaceInfo(panel.ui).label}
      className={cn(
        'min-h-0 min-w-0 flex-1 flex-col',
        state.active === panel.id ? 'flex' : 'hidden',
      )}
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
}
export function Panels() {
  const { state, open } = useWorkspace()
  return (
    <div className="flex min-h-0 min-w-0 flex-col pt-2 pr-3 pb-4 max-md:pl-3 max-md:pb-0 md:order-last">
      <nav
        aria-label="Open tabs"
        className="z-10 -mb-px flex shrink-0 items-center gap-1 pl-3 pr-2 [&>button]:size-[30px]"
      >
        <TabStrip />
        <ToolbarButton label="Apps" icon={Plus} onClick={() => open({ component: 'Launchpad' })} />
      </nav>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-white shadow-xs">
        {state.panels.map(panel => (
          <TabPage key={panel.id} panel={panel} />
        ))}
      </div>
    </div>
  )
}
