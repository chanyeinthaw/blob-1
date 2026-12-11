import type { ProviderModels } from '@blob-1/contracts'
import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { Link } from '@tanstack/react-router'
import { AtomMachine } from '@typeonce/effect-machine/reactivity'
import { MachineState, useMachineResult } from '@typeonce/effect-machine-react'
import { AsyncResult } from 'effect/reactivity'
import type { ReactNode } from 'react'

import { EmptyLine, PageError, tableRowHoverClassName } from '~/components/layout/Page.tsx'
import { SplitDetail } from '~/components/layout/SplitPage.tsx'
import { Switch } from '~/components/ui/switch.tsx'
import { matchCached } from '~/lib/useBackgroundRefresh.ts'
import { cn } from '~/lib/utils.ts'

import { CatalogOwner, useCatalog } from './catalogContext.ts'
import { CatalogEvents } from './catalogMachine.ts'
import { catalogAtom } from './settingsState.ts'

export function ModelsPage() {
  const result = useAtomValue(catalogAtom)
  const retry = useAtomRefresh(catalogAtom)

  return matchCached(result, {
    onInitial: () => (
      <ModelsFrame>
        <EmptyLine>Loading…</EmptyLine>
      </ModelsFrame>
    ),
    onFailure: failure => (
      <ModelsFrame>
        <PageError cause={failure.cause} onRetry={retry} />
      </ModelsFrame>
    ),
    onSuccess: catalog => (
      <CatalogOwner.Provider input={catalog}>
        <ModelsFrame>
          <ModelsContent />
        </ModelsFrame>
      </CatalogOwner.Provider>
    ),
  })
}

function ModelsFrame(props: { readonly children: ReactNode }) {
  return (
    <SplitDetail title="Models" isListView={false} backTo="/" backLabel="Chat" width="wide">
      {props.children}
    </SplitDetail>
  )
}

function ModelsContent() {
  const { machine } = useCatalog()
  return (
    <MachineState machine={machine} path="">
      {({ value }) => <CatalogGroups providers={value.catalog.providers} />}
    </MachineState>
  )
}

function CatalogGroups(props: { readonly providers: ReadonlyArray<ProviderModels> }) {
  const empty =
    props.providers.length === 0 || props.providers.every(provider => provider.models.length === 0)
  if (empty) {
    return (
      <EmptyLine>
        No models available.{' '}
        <Link to="/providers" className="underline underline-offset-4">
          Add a provider
        </Link>
      </EmptyLine>
    )
  }
  return (
    <div className="space-y-7">
      {props.providers.map(provider => (
        <section key={provider.id}>
          <div className="mb-2 flex items-baseline justify-between gap-3 px-2">
            <h2 className="truncate font-mono text-xs font-medium text-muted-foreground">
              {provider.id}
            </h2>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {provider.models.length}
            </span>
          </div>
          <div className="hidden h-9 grid-cols-[minmax(0,1fr)_112px_64px_44px] items-center gap-x-3 border-b border-border px-2 text-sm font-medium text-muted-foreground sm:grid">
            <span>Model</span>
            <span className="text-right">Context</span>
            <span className="text-right">Images</span>
            <span className="text-right">On</span>
          </div>
          <ul className="flex flex-col divide-y">
            {provider.models.map(model => (
              <li
                key={model.id}
                className={cn(
                  'grid grid-cols-1 items-center gap-x-3 gap-y-2 px-2 py-3 sm:min-h-11 sm:grid-cols-[minmax(0,1fr)_112px_64px_44px] sm:py-2',
                  tableRowHoverClassName,
                )}
              >
                <span
                  className={cn(
                    'min-w-0 break-words font-mono text-sm [overflow-wrap:anywhere] sm:truncate',
                    !model.enabled && 'text-muted-foreground',
                  )}
                >
                  {model.id}
                </span>
                <span className="text-sm text-muted-foreground tabular-nums sm:text-right">
                  {(model.limit ?? model.context)?.toLocaleString('en-US') ?? '—'}
                </span>
                <span className="text-sm text-muted-foreground sm:text-right">
                  {model.images ? 'Yes' : '—'}
                </span>
                <span className="flex justify-end">
                  <ModelEnabledSwitch
                    provider={provider.id}
                    model={model.id}
                    enabled={model.enabled}
                  />
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

function ModelEnabledSwitch(props: {
  readonly provider: string
  readonly model: string
  readonly enabled: boolean
}) {
  const machine = CatalogOwner.useMachine()
  const send = useAtomSet(machine.send)
  const busy = AsyncResult.getOrElse(
    useMachineResult(AtomMachine.matches(machine, 'Action.Working')),
    () => false,
  )
  return (
    <Switch
      aria-label={`Enable ${props.model}`}
      checked={props.enabled}
      disabled={busy}
      onCheckedChange={enabled =>
        send(CatalogEvents.SetEnabled({ provider: props.provider, model: props.model, enabled }))
      }
    />
  )
}
