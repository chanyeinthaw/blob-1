import { SignOut } from '~/components/layout/Shell'
import { BlobTile } from '~/components/BlobMark'
import type { BuiltinSurface, Surface, WorkspaceCommand, WorkspaceState } from '@blob-1/contracts'
import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { useCallback, useState, useMemo, useEffect, useRef } from 'react'
import { LayoutGrid } from 'lucide-react'
import { toast } from 'sonner'
import { ToolbarButton } from '~/components/layout/PanelToolbar'
import { PageError } from '~/components/layout/Page'
import { modelsPageAtom } from '~/features/models/modelsState'
import { ModelsPage } from '~/features/models/ModelsPage'
import { WebChatPage } from '~/features/webchat/WebChatPage'
import { matchCached, useChangeRefresh } from '~/lib/useBackgroundRefresh'
import { cn } from '~/lib/utils'
import { WorkspaceContext, workspaceAtom, applyAtom } from './workspaceState'
import { Panels, usePreloadPages } from './Panels'

interface WorkspaceProps {
  readonly initial?: BuiltinSurface | undefined
}
export function Workspace(props: WorkspaceProps) {
  const result = useAtomValue(modelsPageAtom)
  const retry = useAtomRefresh(modelsPageAtom)
  useChangeRefresh('models', retry)
  return matchCached(result, {
    onInitial: () => <div className="m-auto text-muted-foreground">Connecting…</div>,
    onFailure: f => (
      <div className="m-auto">
        <PageError cause={f.cause} onRetry={retry} />
      </div>
    ),
    onSuccess: ({ models }) => <Desktop initial={props.initial} needsSetup={!models.main} />,
  })
}
interface SetupProps {
  readonly onFinish: () => void
}
function Setup({ onFinish }: SetupProps) {
  return (
    <div className="pointer-events-none absolute inset-0 grid place-items-center py-6 px-3">
      <div className="pointer-events-auto flex max-h-[calc(100dvh-48px)] w-full max-w-[680px] flex-col gap-3">
        <div className="flex shrink-0 items-center gap-2">
          <BlobTile className="size-8 rounded-full" />
          <div className="float-bar rounded-2xl rounded-bl-sm px-4 py-3">
            Which models should I use?
          </div>
        </div>
        <div className="panel-card flex min-h-0 flex-col overflow-hidden rounded-[24px] bg-background">
          <ModelsPage onFinish={onFinish} />
        </div>
      </div>
    </div>
  )
}
interface DesktopProps extends WorkspaceProps {
  readonly needsSetup: boolean
}
function Desktop({ initial, needsSetup }: DesktopProps) {
  usePreloadPages()
  const [setup, setSetup] = useState(needsSetup)
  if (setup)
    return (
      <main className="workspace-shell relative size-full">
        <div className="absolute top-3 right-3">
          <SignOut />
        </div>
        <Setup onFinish={() => setSetup(false)} />
      </main>
    )
  return <ConnectedWorkspace initial={initial} />
}
function ConnectedWorkspace({ initial }: WorkspaceProps) {
  const result = useAtomValue(workspaceAtom)
  const retry = useAtomRefresh(workspaceAtom)
  useChangeRefresh('workspace', retry)
  return matchCached(result, {
    onInitial: () => <div className="m-auto">Connecting…</div>,
    onFailure: f => <PageError cause={f.cause} onRetry={retry} />,
    onSuccess: value => <LiveWorkspace state={value} initial={initial} />,
  })
}
interface LiveProps extends WorkspaceProps {
  readonly state: WorkspaceState
}
function LiveWorkspace({ state, initial }: LiveProps) {
  const submit = useAtomSet(applyAtom, { mode: 'promise' })
  const apply = useCallback(
    (p: WorkspaceCommand) => {
      void submit(p).catch(() => toast.error('Could not change workspace'))
    },
    [submit],
  )
  const opened = useRef<BuiltinSurface | undefined>(undefined)
  useEffect(() => {
    if (initial && initial !== opened.current) {
      opened.current = initial
      apply({ action: 'open', ui: { component: initial } })
    }
  }, [initial, apply])
  const actions = useMemo(
    () => ({
      state,
      apply,
      open: (ui: Surface, message?: number) =>
        apply(message ? { action: 'open', message } : { action: 'open', ui }),
    }),
    [state, apply],
  )
  const tabs = state.panels.length > 0
  return (
    <WorkspaceContext.Provider value={actions}>
      <main
        className={cn(
          'workspace-shell relative grid size-full min-w-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]',
          tabs && 'with-tabs',
        )}
      >
        {tabs && <Panels />}
        <section key="chat" aria-label="Chat" className="flex min-h-0 min-w-0 flex-col">
          {!tabs && (
            <div className="absolute top-3 right-3 z-10 rounded-xl bg-white shadow-xs">
              <ToolbarButton
                label="Apps"
                icon={LayoutGrid}
                onClick={() => actions.open({ component: 'Launchpad' })}
              />
            </div>
          )}
          <WebChatPage />
        </section>
      </main>
    </WorkspaceContext.Provider>
  )
}
