import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { AtomMachine } from '@typeonce/effect-machine/reactivity'
import { MachineState, useMachineResult } from '@typeonce/effect-machine-react'
import { AsyncResult } from 'effect/reactivity'
import { ExternalLink, Pin, Plus, X } from 'lucide-react'
import { type FormEvent, useCallback, useEffect, useState } from 'react'

import { ConfirmDialog } from '~/components/ConfirmDialog'
import { EmptyLine, PageError } from '~/components/layout/Page'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '~/components/ui/dialog'
import { Input } from '~/components/ui/input'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '~/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { machineAtomsForBot } from '~/lib/runtime'
import { createPersistentMachineContext } from '~/lib/shellMachines'
import { matchCached, useChangeRefresh } from '~/lib/useBackgroundRefresh'

import { browserTabsAtomFor, browserThumbnailAtomFor } from './browserTabsState'
import { BrowserTabsEvents, type BrowserTabsInput, BrowserTabsMachine } from './browserTabsMachine'
import { BrowserLiveView } from './live/BrowserLiveView'

const BrowserTabsOwner = createPersistentMachineContext(
  'browser-tabs',
  ({ input, scopeKey }: { readonly input: BrowserTabsInput; readonly scopeKey: string }) =>
    machineAtomsForBot(scopeKey).make(BrowserTabsMachine, input),
)

interface BrowserTabsPanelProps {
  readonly instanceKey: string
}

/** Browser-tab list embedded at the right edge of a bot chat. */
export function BrowserTabsPanel(props: BrowserTabsPanelProps) {
  const atom = browserTabsAtomFor(props.instanceKey)
  const result = useAtomValue(atom)
  const retry = useAtomRefresh(atom)

  return (
    <aside className="flex w-80 shrink-0 flex-col border-l bg-background max-md:absolute max-md:inset-y-0 max-md:right-0 max-md:z-20 max-md:w-[min(20rem,88vw)] max-md:shadow-lg">
      {/* oxlint-disable react/no-unstable-nested-components -- these are render callbacks, not components */}
      {matchCached(result, {
        onInitial: () => <EmptyLine>Loading…</EmptyLine>,
        onFailure: failure => (
          <div className="p-4">
            <PageError cause={failure.cause} onRetry={retry} />
          </div>
        ),
        onSuccess: page => (
          <BrowserTabsOwner.Provider input={page} scopeKey={props.instanceKey}>
            <BrowserTabsBody instanceKey={props.instanceKey} />
          </BrowserTabsOwner.Provider>
        ),
      })}
    </aside>
  )
}

function BrowserTabsBody(props: BrowserTabsPanelProps) {
  const machine = BrowserTabsOwner.useMachine()
  const send = useAtomSet(machine.send)
  useEffect(() => {
    send(BrowserTabsEvents.Refresh())
  }, [send])
  const refresh = useCallback(() => send(BrowserTabsEvents.Refresh()), [send])
  useChangeRefresh(props.instanceKey, 'browser', refresh)

  const mutating = AsyncResult.getOrElse(
    useMachineResult(AtomMachine.matches(machine, 'Mutation.Working')),
    () => false,
  )
  const [newTabOpen, setNewTabOpen] = useState(false)
  const [selectedTab, setSelectedTab] = useState<string | null>(null)

  return (
    <MachineState machine={machine} path="">
      {({ value }) => {
        const selected = value.data.tabs.find(tab => tab.tab === selectedTab)
        return (
          <>
            <div className="flex items-center gap-2 border-b px-4 py-3">
              <h2 className="mr-auto text-sm font-semibold">Browser</h2>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label="New tab"
                      onClick={() => setNewTabOpen(true)}
                    />
                  }
                >
                  <Plus />
                </TooltipTrigger>
                <TooltipContent>New tab</TooltipContent>
              </Tooltip>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              {value.data.tabs.length === 0 ? (
                <EmptyLine>No browser tabs.</EmptyLine>
              ) : (
                <div className="flex flex-col gap-3">
                  {value.data.tabs.map(tab => (
                    <BrowserTabCard
                      key={tab.tab}
                      instanceKey={props.instanceKey}
                      tab={tab}
                      disabled={mutating}
                      onOpen={() => setSelectedTab(tab.tab)}
                      onKeep={() => send(BrowserTabsEvents.KeepTab({ tab: tab.tab }))}
                      onClose={() => send(BrowserTabsEvents.CloseTab({ tab: tab.tab }))}
                    />
                  ))}
                </div>
              )}
            </div>
            <NewTabDialog
              open={newTabOpen}
              busy={mutating}
              onOpenChange={setNewTabOpen}
              onSubmit={url => {
                send(BrowserTabsEvents.OpenTab({ url }))
                setNewTabOpen(false)
              }}
            />
            <Sheet
              open={selected !== undefined}
              onOpenChange={open => {
                if (!open) setSelectedTab(null)
              }}
            >
              <SheetContent className="gap-0 p-0 sm:max-w-3xl md:max-w-5xl max-md:w-screen max-md:max-w-none">
                {selected === undefined ? null : (
                  <>
                    <SheetHeader className="border-b pr-12">
                      <SheetTitle className="truncate">{selected.title}</SheetTitle>
                      <SheetDescription className="truncate">{selected.url}</SheetDescription>
                    </SheetHeader>
                    <BrowserLiveView
                      instanceKey={props.instanceKey}
                      tab={selected}
                      onTakeControl={() =>
                        send(BrowserTabsEvents.TakeControl({ tab: selected.tab }))
                      }
                      onReleaseControl={() =>
                        send(BrowserTabsEvents.ReleaseControl({ tab: selected.tab }))
                      }
                    />
                  </>
                )}
              </SheetContent>
            </Sheet>
          </>
        )
      }}
    </MachineState>
  )
}

interface BrowserTabCardProps {
  readonly instanceKey: string
  readonly tab: BrowserTabsInput['tabs'][number]
  readonly disabled: boolean
  readonly onOpen: () => void
  readonly onKeep: () => void
  readonly onClose: () => void
}

function BrowserTabCard(props: BrowserTabCardProps) {
  const host = hostOf(props.tab.url)
  return (
    <article className="overflow-hidden rounded-xl border bg-card">
      <button type="button" onClick={props.onOpen} className="block w-full text-left">
        <TabThumbnail instanceKey={props.instanceKey} tab={props.tab.tab} title={props.tab.title} />
        <span className="block px-3 pt-2 text-sm font-medium break-words">
          <span className="line-clamp-1">{props.tab.title}</span>
        </span>
        <span className="block truncate px-3 text-xs text-muted-foreground">{host}</span>
      </button>
      <div className="flex items-center gap-1 px-2 py-2">
        {props.tab.kept ? (
          <Badge variant="outline" className="mr-auto">
            Kept
          </Badge>
        ) : props.tab.task !== null ? (
          <span className="mr-auto truncate px-1 text-xs text-muted-foreground">
            Task {props.tab.task}
          </span>
        ) : (
          <span className="mr-auto" />
        )}
        {props.tab.control === 'agent' ? (
          <span className="px-1 text-xs text-muted-foreground">Agent</span>
        ) : props.tab.control === 'you' ? (
          <span className="px-1 text-xs text-muted-foreground">You</span>
        ) : props.tab.control === 'another' ? (
          <span className="px-1 text-xs text-muted-foreground">Viewer</span>
        ) : null}
        {props.tab.task !== null && !props.tab.kept ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Keep open"
                  disabled={props.disabled}
                  onClick={props.onKeep}
                />
              }
            >
              <Pin />
            </TooltipTrigger>
            <TooltipContent>Keep open</TooltipContent>
          </Tooltip>
        ) : null}
        {props.tab.kept ? (
          <ConfirmDialog
            trigger={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Close tab"
                disabled={props.disabled}
              >
                <X />
              </Button>
            }
            tooltip="Close tab"
            title="Close this tab?"
            detail="This kept tab will close in the bot's browser."
            confirmLabel="Close tab"
            onConfirm={props.onClose}
          />
        ) : (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Close tab"
                  disabled={props.disabled}
                  onClick={props.onClose}
                />
              }
            >
              <X />
            </TooltipTrigger>
            <TooltipContent>Close tab</TooltipContent>
          </Tooltip>
        )}
      </div>
    </article>
  )
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

interface TabThumbnailProps {
  readonly instanceKey: string
  readonly tab: string
  readonly title: string
}

function TabThumbnail(props: TabThumbnailProps) {
  const atom = browserThumbnailAtomFor(`${props.instanceKey}/${props.tab}`)
  const result = useAtomValue(atom)
  const refresh = useAtomRefresh(atom)

  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    const timer = window.setInterval(tick, 5_000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [refresh])

  const thumbnail = AsyncResult.getOrElse(result, () => null)
  return (
    <span className="flex aspect-[8/5] items-center justify-center overflow-hidden border-b bg-secondary">
      {thumbnail === null ? (
        <ExternalLink className="size-5 text-muted-foreground" />
      ) : (
        <img
          src={`data:image/jpeg;base64,${thumbnail.jpeg}`}
          alt=""
          className="size-full object-cover"
        />
      )}
    </span>
  )
}

interface NewTabDialogProps {
  readonly open: boolean
  readonly busy: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly onSubmit: (url: string | null) => void
}

function NewTabDialog(props: NewTabDialogProps) {
  const [url, setUrl] = useState('')
  const submit = (event: FormEvent) => {
    event.preventDefault()
    props.onSubmit(url.trim() === '' ? null : url.trim())
    setUrl('')
  }
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New browser tab</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <Input
            aria-label="URL"
            placeholder="https://example.com"
            value={url}
            onChange={event => setUrl(event.target.value)}
          />
          <DialogFooter>
            <Button type="submit" disabled={props.busy}>
              Open tab
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
