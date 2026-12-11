import type { AgentPlugin, PluginStatus } from '@blob-1/contracts'
import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { AtomMachine } from '@typeonce/effect-machine/reactivity'
import { MachineState, useMachineResult } from '@typeonce/effect-machine-react'
import { AsyncResult } from 'effect/reactivity'
import { type ReactNode, useCallback, useEffect } from 'react'

import { EmptyLine, PageError, tableRowHoverClassName } from '~/components/layout/Page.tsx'
import { Button } from '~/components/ui/button.tsx'
import { SplitDetail } from '~/components/layout/SplitPage.tsx'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select.tsx'
import { Switch } from '~/components/ui/switch.tsx'
import { useAgentsRoot } from '~/features/shell/agentsContext.tsx'
import { MachineAtoms } from '~/lib/runtime.ts'
import { createPersistentMachineContext } from '~/lib/shellMachines.tsx'
import { matchCached, useChangeRefresh } from '~/lib/useBackgroundRefresh.ts'
import { cn } from '~/lib/utils.ts'

import { PluginsEvents, PluginsMachine } from './pluginsMachine.ts'
import { pluginsAtomFor } from './settingsState.ts'

const PluginsOwner = createPersistentMachineContext(
  'settings-plugins',
  ({ input }: { readonly input: { agentId: string; plugins: ReadonlyArray<AgentPlugin> } }) =>
    MachineAtoms.make(PluginsMachine, input),
)

const statusLabels = {
  running: 'Running',
  starting: 'Starting',
  stopped: 'Stopped',
  error: 'Error',
} satisfies Record<PluginStatus, string>

export function AgentPluginsPage(props: {
  readonly agentId: string
  readonly isListView: boolean
}) {
  const agentName =
    useAgentsRoot()?.agents.find(entry => entry.id === props.agentId)?.name ?? props.agentId
  const atom = pluginsAtomFor(props.agentId)
  const result = useAtomValue(atom)
  const retry = useAtomRefresh(atom)

  const wrap = (children: ReactNode) => (
    <SplitDetail
      title="Plugins"
      isListView={props.isListView}
      backTo="/settings/agents/$agentId"
      backParams={{ agentId: props.agentId }}
      backLabel={agentName}
      width="wide"
    >
      {children}
    </SplitDetail>
  )

  return matchCached(result, {
    onInitial: () => wrap(<EmptyLine>Loading…</EmptyLine>),
    onFailure: failure => wrap(<PageError cause={failure.cause} onRetry={retry} />),
    onSuccess: plugins => (
      <PluginsOwner.Provider input={{ agentId: props.agentId, plugins }} scopeKey={props.agentId}>
        {wrap(<PluginsList />)}
      </PluginsOwner.Provider>
    ),
  })
}

function PluginsList() {
  const machine = PluginsOwner.useMachine()
  const send = useAtomSet(machine.send)
  const refresh = useCallback(() => send(PluginsEvents.Refresh()), [send])
  useEffect(() => refresh(), [refresh])
  useChangeRefresh('plugins', refresh)

  return (
    <MachineState machine={machine} path="">
      {({ value }) =>
        value.plugins.length === 0 ? (
          <EmptyLine>No plugins installed.</EmptyLine>
        ) : (
          <div>
            <div className="hidden h-10 grid-cols-[minmax(0,1fr)_96px_150px_140px_76px_44px] items-center gap-x-3 border-b border-border px-2 text-sm font-medium text-muted-foreground md:grid">
              <span>Plugin</span>
              <span>Status</span>
              <span>Version</span>
              <span>Rollback</span>
              <span>Reload</span>
              <span className="text-right">On</span>
            </div>
            <ul className="flex flex-col divide-y">
              {value.plugins.map(plugin => (
                <PluginRow key={plugin.name} plugin={plugin} />
              ))}
            </ul>
          </div>
        )
      }
    </MachineState>
  )
}

function PluginRow(props: { readonly plugin: AgentPlugin }) {
  const machine = PluginsOwner.useMachine()
  const send = useAtomSet(machine.send)
  const busy = AsyncResult.getOrElse(
    useMachineResult(AtomMachine.matches(machine, 'Action.Working')),
    () => false,
  )
  const plugin = props.plugin
  const versions = plugin.versions.toSorted((a, b) => b.version - a.version)
  const versionItems = versions.map(version => ({
    value: String(version.version),
    label: `v${version.version}${version.version === plugin.currentVersion ? ' (current)' : ''}`,
  }))

  return (
    <li
      className={cn(
        'grid grid-cols-1 items-center gap-x-3 gap-y-2 px-2 py-3 md:min-h-12 md:grid-cols-[minmax(0,1fr)_96px_150px_140px_76px_44px] md:py-2',
        tableRowHoverClassName,
      )}
    >
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium">{plugin.name}</span>
        {plugin.error === null ? null : (
          <span className="mt-0.5 block break-words text-xs text-destructive [overflow-wrap:anywhere]">
            {plugin.error}
          </span>
        )}
      </span>
      <span
        className={cn(
          'text-sm',
          plugin.status === 'error' ? 'text-destructive' : 'text-muted-foreground',
        )}
      >
        {statusLabels[plugin.status]}
      </span>
      <span className="font-mono text-xs text-muted-foreground">v{plugin.currentVersion}</span>
      <span>
        <Select
          value={String(plugin.currentVersion)}
          items={versionItems}
          disabled={busy || versionItems.length === 0}
          onValueChange={next => {
            const version = Number(next)
            if (next !== null && version !== plugin.currentVersion) {
              send(PluginsEvents.Rollback({ name: plugin.name, version }))
            }
          }}
        >
          <SelectTrigger className="w-full" aria-label={`Version for ${plugin.name}`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {versionItems.map(version => (
                <SelectItem key={version.value} value={version.value}>
                  {version.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </span>
      <span>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={busy || !plugin.enabled}
          onClick={() => send(PluginsEvents.Reload({ name: plugin.name }))}
        >
          Reload
        </Button>
      </span>
      <span className="flex justify-end">
        <Switch
          aria-label={`Enable ${plugin.name}`}
          checked={plugin.enabled}
          disabled={busy}
          onCheckedChange={enabled =>
            send(PluginsEvents.SetEnabled({ name: plugin.name, enabled }))
          }
        />
      </span>
    </li>
  )
}
