import { Link, Outlet, useRouterState } from '@tanstack/react-router'
import { ChevronLeft, Cpu, Home, Plug } from 'lucide-react'

import { focusRingClassName } from '~/components/layout/Page.tsx'
import { SplitItem, SplitPage } from '~/components/layout/SplitPage.tsx'
import { useAgentsRoot } from '~/features/shell/agentsContext.tsx'
import { cn } from '~/lib/utils.ts'

const agentIdFromPath = (pathname: string) =>
  /^\/settings\/agents\/([^/]+)/.exec(pathname)?.[1] ?? null

export function SettingsShell() {
  const pathname = useRouterState({ select: state => state.location.pathname })
  const agentId = agentIdFromPath(pathname)
  return agentId === null ? null : <AgentSettingsFrame agentId={agentId} pathname={pathname} />
}

function AgentSettingsFrame(props: { readonly agentId: string; readonly pathname: string }) {
  const agents = useAgentsRoot()?.agents ?? []
  const agent = agents.find(entry => entry.id === props.agentId)
  const agentName = agent?.name ?? props.agentId
  const base = `/settings/agents/${props.agentId}`
  const isListView = props.pathname === base || props.pathname === `${base}/`
  const isActive = (segment: string) => props.pathname.startsWith(`${base}/${segment}`)

  return (
    <SplitPage
      title={agentName}
      titleLeading={
        <Link
          to="/agents/$agentId"
          params={{ agentId: props.agentId }}
          aria-label={`Back to ${agentName} chat`}
          className={cn(
            '-ml-1.5 grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-border/50 hover:text-foreground',
            focusRingClassName,
          )}
        >
          <ChevronLeft className="size-4" />
        </Link>
      }
      isListView={isListView}
      items={
        <>
          <SplitItem
            to="/settings/agents/$agentId/general"
            params={{ agentId: props.agentId }}
            label="General"
            icon={<Home className="size-4 shrink-0 text-muted-foreground" />}
            isActive={isActive('general') || isListView}
          />
          <SplitItem
            to="/settings/agents/$agentId/models"
            params={{ agentId: props.agentId }}
            label="Models"
            icon={<Cpu className="size-4 shrink-0 text-muted-foreground" />}
            isActive={isActive('models')}
          />
          <SplitItem
            to="/settings/agents/$agentId/plugins"
            params={{ agentId: props.agentId }}
            label="Plugins"
            icon={<Plug className="size-4 shrink-0 text-muted-foreground" />}
            isActive={isActive('plugins')}
          />
        </>
      }
    >
      <Outlet />
    </SplitPage>
  )
}
