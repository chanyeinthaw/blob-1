import { SignOut } from '~/components/layout/Shell'
import { BlobTile } from '~/components/BlobMark'
import type { BuiltinSurface, Surface, WorkspaceCommand, WorkspaceState } from '@blob-1/contracts'
import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { AsyncResult } from 'effect/reactivity'
import { useCallback, useState, useMemo, useEffect, useRef } from 'react'
import { LayoutGrid } from 'lucide-react'
import { toast } from 'sonner'
import { ToolbarButton } from '~/components/layout/PanelToolbar'
import { PageError } from '~/components/layout/Page'
import { modelsPageAtom } from '~/features/models/modelsState'
import { ModelsPage } from '~/features/models/ModelsPage'
import { WebChatPage } from '~/features/webchat/WebChatPage'
import { registry } from '~/lib/registry'
import { matchCached, useChangeRefresh } from '~/lib/useBackgroundRefresh'
import { cn } from '~/lib/utils'
import {
  WorkspaceContext,
  applyAtom,
  hasPanelsAtom,
  liveWorkspaceAtom,
  mobileScreenAtom,
  panelsAtom,
  reconcileWorkspace,
  reduceWorkspace,
  useWorkspace,
  workspaceAtom,
  workspaceOverrideAtom,
} from './workspaceState'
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
  const submit = useAtomSet(applyAtom, { mode: 'promise' })
  const sync = useRef({ inFlight: 0, expectedEchoes: 0, queue: Promise.resolve() })
  const syncedRef = useRef<WorkspaceState | null>(null)
  const fetchedValue = AsyncResult.isSuccess(result) ? result.value : null

  useEffect(() => {
    if (!fetchedValue || fetchedValue === syncedRef.current) return
    syncedRef.current = fetchedValue
    if (sync.current.inFlight === 0) {
      registry.set(
        workspaceOverrideAtom,
        reconcileWorkspace(registry.get(liveWorkspaceAtom), fetchedValue),
      )
    }
  }, [fetchedValue])

  const onWorkspaceChange = useCallback(() => {
    if (sync.current.expectedEchoes > 0) {
      sync.current.expectedEchoes -= 1
      return
    }
    retry()
  }, [retry])

  useChangeRefresh('workspace', onWorkspaceChange)

  const apply = useCallback(
    (command: WorkspaceCommand) => {
      const current = registry.get(liveWorkspaceAtom)
      if (!current) return
      const next = reduceWorkspace(current, command)
      if (command.action === 'open' || command.action === 'focus')
        registry.set(mobileScreenAtom, 'tabs')
      if (next.panels.length === 0) registry.set(mobileScreenAtom, 'chat')
      if (next === current && (command.action === 'focus' || command.action === 'reorder')) return
      registry.set(workspaceOverrideAtom, next)
      sync.current.inFlight += 1
      sync.current.expectedEchoes += 1
      sync.current.queue = sync.current.queue.then(() =>
        submit(command).then(
          serverState => {
            sync.current.inFlight -= 1
            if (sync.current.inFlight === 0) {
              registry.set(
                workspaceOverrideAtom,
                reconcileWorkspace(registry.get(liveWorkspaceAtom), serverState),
              )
            }
          },
          () => {
            sync.current.inFlight = Math.max(0, sync.current.inFlight - 1)
            sync.current.expectedEchoes = Math.max(0, sync.current.expectedEchoes - 1)
            toast.error('Could not change workspace')
            if (sync.current.inFlight === 0) retry()
          },
        ),
      )
    },
    [submit, retry],
  )

  const open = useCallback(
    (ui: Surface, message?: number) =>
      apply(message ? { action: 'open', ui, message } : { action: 'open', ui }),
    [apply],
  )

  const actions = useMemo(() => ({ apply, open }), [apply, open])

  return matchCached(result, {
    onInitial: () => <div className="m-auto">Connecting…</div>,
    onFailure: f => <PageError cause={f.cause} onRetry={retry} />,
    onSuccess: () => (
      <WorkspaceContext.Provider value={actions}>
        <LiveWorkspace initial={initial} />
      </WorkspaceContext.Provider>
    ),
  })
}

function LiveWorkspace({ initial }: WorkspaceProps) {
  const { open } = useWorkspace()
  const tabs = useAtomValue(hasPanelsAtom)
  const screen = useAtomValue(mobileScreenAtom)
  const opened = useRef<BuiltinSurface | undefined>(undefined)
  const host = tabs && screen === 'tabs'
  useEffect(() => {
    document.documentElement.toggleAttribute('data-app-host', host)
    const mobile = window.matchMedia('(max-width: 1023px)').matches
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', host && mobile ? '#09090b' : '#fafafa')
  }, [host])
  useEffect(() => {
    if (initial && initial !== opened.current) {
      opened.current = initial
      open({ component: initial })
    }
  }, [initial, open])
  return (
    <main
      className={cn(
        'workspace-shell relative grid size-full min-w-0 pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] lg:pt-[env(safe-area-inset-top)] lg:pb-[env(safe-area-inset-bottom)]',
        tabs && 'with-tabs',
      )}
    >
      <BarTint key={host ? 'host' : 'chat'} color={host ? '#09090b' : '#ffffff'} />
      {tabs && <Panels className={screen === 'chat' ? 'max-lg:hidden' : undefined} />}
      <section
        key="chat"
        aria-label="Chat"
        className={cn(
          'flex min-h-0 min-w-0 flex-col max-lg:pt-[env(safe-area-inset-top)] max-lg:pb-[env(safe-area-inset-bottom)]',
          host && 'max-lg:hidden',
        )}
      >
        {!tabs && (
          <div className="absolute top-3 right-3 z-10 hidden rounded-xl bg-white shadow-xs lg:block">
            <ToolbarButton
              label="Apps"
              icon={LayoutGrid}
              onClick={() => open({ component: 'Launchpad' })}
            />
          </div>
        )}
        <AppsButton />
        <WebChatPage />
      </section>
    </main>
  )
}

interface BarTintProps {
  readonly color: string
}
/** Safari 26 tints its bars from a fixed element at the top and samples it only once, so callers remount this strip with a new key to recolor them. */
function BarTint({ color }: BarTintProps) {
  return (
    <div
      aria-hidden
      style={{ backgroundColor: color }}
      className="pointer-events-none fixed inset-x-0 top-0 z-[2147483000] h-3 lg:hidden"
    />
  )
}

/** Mobile entry to the app layer, floating over chat; the badge counts apps that are already open. */
function AppsButton() {
  const panels = useAtomValue(panelsAtom)
  const { open } = useWorkspace()
  const count = panels.filter(panel => panel.ui.component !== 'Launchpad').length
  return (
    <button
      type="button"
      aria-label={count ? `Apps, ${count} open` : 'Apps'}
      onClick={() => open({ component: 'Launchpad' })}
      className="absolute top-[max(0.75rem,env(safe-area-inset-top))] right-3 z-10 grid size-11 place-items-center rounded-full bg-zinc-950 text-white shadow-lg active:scale-95 lg:hidden"
    >
      <LayoutGrid className="size-5" />
      {count > 0 && (
        <span className="absolute -top-1 -right-1 grid h-5 min-w-5 place-items-center rounded-full bg-white px-1 text-xs font-semibold text-zinc-950 ring-2 ring-zinc-950">
          {count}
        </span>
      )}
    </button>
  )
}
