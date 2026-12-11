import { useAtomValue } from '@effect/atom-react'
import { Link, useRouterState } from '@tanstack/react-router'
import { AsyncResult } from 'effect/reactivity'
import { Cloud, Cpu, LogOut, type LucideIcon, Plus } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { toast } from 'sonner'

import { BlobTile } from '~/components/BlobMark.tsx'
import { ConfirmDialog } from '~/components/ConfirmDialog.tsx'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip.tsx'
import { AgentAvatar } from '~/features/shell/AgentAvatar.tsx'
import { AgentsOwner, AgentsRefresher, useAgentsRoot } from '~/features/shell/agentsContext.tsx'
import { agentsListAtom } from '~/features/shell/agentsState.ts'
import { connectionAtom } from '~/features/shell/connection.ts'
import { CreateAgentDialog } from '~/features/shell/CreateAgentDialog.tsx'
import { ShellMachinesProvider } from '~/lib/shellMachines.tsx'
import { cn } from '~/lib/utils.ts'

import { focusRingClassName } from './Page.tsx'

const activeAgentId = (pathname: string) =>
  /^\/agents\/([^/]+)/.exec(pathname)?.[1] ??
  /^\/settings\/agents\/([^/]+)/.exec(pathname)?.[1] ??
  null

const signOut = () => {
  void window.fetch('/api/logout', { method: 'POST' }).then(
    response => {
      if (response.ok) window.location.assign('/')
      else toast.error('Sign out failed. Try again.')
    },
    () => toast.error('Sign out failed. Try again.'),
  )
}

function useConnection() {
  const result = useAtomValue(connectionAtom)
  return AsyncResult.match(result, {
    onInitial: () => ({ label: 'Connecting…', dot: 'bg-ring' }),
    onFailure: () => ({ label: 'Offline', dot: 'bg-destructive' }),
    onSuccess: ({ value }) =>
      value ? { label: 'Connected', dot: 'bg-ok' } : { label: 'Offline', dot: 'bg-destructive' },
  })
}

function ConnectionDot() {
  const connection = useConnection()
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={connection.label}
            className={cn(
              'grid size-8 cursor-default place-items-center rounded-full',
              focusRingClassName,
            )}
          />
        }
      >
        <span aria-hidden="true" className={cn('size-2 rounded-full', connection.dot)} />
        <output className="sr-only">{connection.label}</output>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={10}>
        {connection.label}
      </TooltipContent>
    </Tooltip>
  )
}

interface AgentLinkProps {
  readonly id: string
  readonly name: string
  readonly active: boolean
  readonly mobile?: boolean
}

function AgentLink(props: AgentLinkProps) {
  if (props.mobile === true) {
    return (
      <Link
        to="/agents/$agentId"
        params={{ agentId: props.id }}
        className={cn(
          'flex h-9 shrink-0 items-center rounded-full px-3 text-xs font-medium transition-colors',
          focusRingClassName,
          props.active
            ? 'bg-background text-foreground shadow-xs ring-1 ring-border'
            : 'text-muted-foreground hover:bg-border/50 hover:text-foreground',
        )}
      >
        {props.name}
      </Link>
    )
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            to="/agents/$agentId"
            params={{ agentId: props.id }}
            aria-label={props.name}
            className={cn(
              'grid size-9 place-items-center rounded-xl transition-all',
              focusRingClassName,
              props.active
                ? 'ring-2 ring-foreground ring-offset-2 ring-offset-shelf'
                : 'opacity-80 hover:opacity-100',
            )}
          />
        }
      >
        <AgentAvatar id={props.id} name={props.name} className="size-9" />
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={10}>
        {props.name}
      </TooltipContent>
    </Tooltip>
  )
}

function NewAgentRailButton(props: { readonly onCreateAgent: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label="New agent"
            onClick={props.onCreateAgent}
            className={cn(
              'grid size-9 cursor-pointer place-items-center rounded-full border border-dashed border-border text-muted-foreground transition-colors hover:border-foreground/40 hover:bg-border/40 hover:text-foreground',
              focusRingClassName,
            )}
          />
        }
      >
        <Plus className="size-4" />
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={10}>
        New agent
      </TooltipContent>
    </Tooltip>
  )
}

const globalLinks = [
  { to: '/providers', label: 'Providers', icon: Cloud },
  { to: '/models', label: 'Models', icon: Cpu },
] as const satisfies ReadonlyArray<{
  readonly to: string
  readonly label: string
  readonly icon: LucideIcon
}>

function GlobalRailLink(props: (typeof globalLinks)[number]) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            to={props.to}
            aria-label={props.label}
            className={cn(
              'grid size-9 place-items-center rounded-full transition-colors',
              focusRingClassName,
            )}
            inactiveProps={{
              className: 'text-muted-foreground hover:bg-border/50 hover:text-foreground',
            }}
            activeProps={{
              className: 'bg-background text-foreground shadow-xs ring-1 ring-border',
            }}
          />
        }
      >
        <props.icon className="size-4" />
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={10}>
        {props.label}
      </TooltipContent>
    </Tooltip>
  )
}

function Rail(props: { readonly onCreateAgent: () => void }) {
  const agents = useAgentsRoot()?.agents ?? []
  const pathname = useRouterState({ select: state => state.location.pathname })
  const activeId = activeAgentId(pathname)
  return (
    <header className="fixed inset-y-0 left-0 z-20 hidden w-16 flex-col items-center pt-5 pb-3 md:flex">
      <nav aria-label="Agents" className="flex flex-col items-center gap-2">
        {agents.map(agent => (
          <AgentLink
            key={agent.id}
            id={agent.id}
            name={agent.name}
            active={activeId === agent.id}
          />
        ))}
        <NewAgentRailButton onCreateAgent={props.onCreateAgent} />
      </nav>
      <div aria-hidden="true" className="my-3 h-px w-6 bg-border" />
      <nav aria-label="Global" className="flex flex-col items-center gap-2">
        {globalLinks.map(link => (
          <GlobalRailLink key={link.to} {...link} />
        ))}
      </nav>
      <div className="mt-auto flex flex-col items-center gap-2">
        <ConnectionDot />
        <ConfirmDialog
          tooltip="Sign out"
          tooltipSide="right"
          tooltipSideOffset={10}
          trigger={
            <button
              type="button"
              aria-label="Sign out"
              className={cn(
                'grid size-9 cursor-pointer place-items-center rounded-full text-muted-foreground transition-colors hover:bg-border/50 hover:text-foreground',
                focusRingClassName,
              )}
            >
              <LogOut className="size-4" />
            </button>
          }
          title="Sign out?"
          confirmLabel="Sign out"
          confirmVariant="default"
          onConfirm={signOut}
        />
      </div>
    </header>
  )
}

function MobileHeader(props: { readonly onCreateAgent: () => void }) {
  const agents = useAgentsRoot()?.agents ?? []
  const pathname = useRouterState({ select: state => state.location.pathname })
  const activeId = activeAgentId(pathname)
  return (
    <>
      <header className="bg-shelf pt-[env(safe-area-inset-top)] md:hidden">
        <div className="flex h-12 items-center gap-2.5 pr-[max(1rem,env(safe-area-inset-right))] pl-[max(1rem,env(safe-area-inset-left))]">
          <BlobTile className="size-7" />
          <p className="text-sm font-semibold">Blob-1</p>
          <div className="-mr-1.5 ml-auto">
            <ConfirmDialog
              trigger={
                <button
                  type="button"
                  aria-label="Sign out"
                  className={cn(
                    'grid size-10 cursor-pointer place-items-center rounded-full text-muted-foreground transition-colors hover:bg-border/50 hover:text-foreground',
                    focusRingClassName,
                  )}
                >
                  <LogOut className="size-4" />
                </button>
              }
              title="Sign out?"
              confirmLabel="Sign out"
              confirmVariant="default"
              onConfirm={signOut}
            />
          </div>
        </div>
      </header>
      <div className="sticky top-0 z-20 border-b border-border/70 bg-shelf md:hidden">
        <nav
          aria-label="Agents and global settings"
          className="scrollbar-hide flex items-center gap-1 overflow-x-auto py-2 pr-[max(0.75rem,env(safe-area-inset-right))] pl-[max(0.75rem,env(safe-area-inset-left))]"
        >
          {agents.map(agent => (
            <AgentLink
              key={agent.id}
              id={agent.id}
              name={agent.name}
              active={activeId === agent.id}
              mobile
            />
          ))}
          <button
            type="button"
            aria-label="New agent"
            onClick={props.onCreateAgent}
            className={cn(
              'grid size-8 shrink-0 cursor-pointer place-items-center rounded-full border border-dashed border-border text-muted-foreground',
              focusRingClassName,
            )}
          >
            <Plus className="size-3.5" />
          </button>
          <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-border" />
          {globalLinks.map(link => (
            <Link
              key={link.to}
              to={link.to}
              className={cn(
                'flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors',
                focusRingClassName,
              )}
              inactiveProps={{
                className: 'text-muted-foreground hover:bg-border/50 hover:text-foreground',
              }}
              activeProps={{
                className: 'bg-background text-foreground shadow-xs ring-1 ring-border',
              }}
            >
              <link.icon className="size-3.5" />
              {link.label}
            </Link>
          ))}
        </nav>
      </div>
    </>
  )
}

function ShellInner(props: { readonly children: ReactNode }) {
  const [createOpen, setCreateOpen] = useState(false)
  return (
    <div className="flex min-h-dvh flex-col bg-shelf">
      <AgentsRefresher />
      <Rail onCreateAgent={() => setCreateOpen(true)} />
      <MobileHeader onCreateAgent={() => setCreateOpen(true)} />
      <main className="flex min-w-0 flex-1 flex-col md:ml-16 md:h-dvh md:max-h-dvh md:min-h-0 md:py-2">
        {props.children}
      </main>
      <CreateAgentDialog open={createOpen} onOpenChange={setCreateOpen} />
    </div>
  )
}

export function Shell(props: { readonly children: ReactNode }) {
  const result = useAtomValue(agentsListAtom)
  const initialAgents = AsyncResult.match(result, {
    onInitial: () => [],
    onFailure: () => [],
    onSuccess: ({ value }) => value,
  })
  return (
    <ShellMachinesProvider>
      <AgentsOwner.Provider
        input={initialAgents}
        scopeKey={AsyncResult.isSuccess(result) ? 'loaded' : 'initial'}
      >
        <ShellInner>{props.children}</ShellInner>
      </AgentsOwner.Provider>
    </ShellMachinesProvider>
  )
}
