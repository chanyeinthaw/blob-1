import type { AgentModels, ModelCatalog, ProviderModels, Reasoning, Slot } from '@blob-1/contracts'
import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { Link } from '@tanstack/react-router'
import { AtomMachine } from '@typeonce/effect-machine/reactivity'
import { MachineState, useMachineResult } from '@typeonce/effect-machine-react'
import { AsyncResult } from 'effect/reactivity'
import type { ReactNode } from 'react'

import { EmptyLine, FieldRow, PageError, Section } from '~/components/layout/Page.tsx'
import { SplitDetail } from '~/components/layout/SplitPage.tsx'
import { Button } from '~/components/ui/button.tsx'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select.tsx'
import { useAgentsRoot } from '~/features/shell/agentsContext.tsx'
import { MachineAtoms } from '~/lib/runtime.ts'
import { createPersistentMachineContext } from '~/lib/shellMachines.tsx'
import { matchCached } from '~/lib/useBackgroundRefresh.ts'
import { cn } from '~/lib/utils.ts'

import { CatalogOwner, useCatalog } from './catalogContext.ts'
import { RolesEvents, RolesMachine } from './rolesMachine.ts'
import { catalogAtom, rolesAtomFor } from './settingsState.ts'

const RolesOwner = createPersistentMachineContext(
  'settings-roles',
  ({ input }: { readonly input: { agentId: string; roles: AgentModels } }) =>
    MachineAtoms.make(RolesMachine, input),
)

export function AgentModelsPage(props: { readonly agentId: string; readonly isListView: boolean }) {
  const agentName =
    useAgentsRoot()?.agents.find(entry => entry.id === props.agentId)?.name ?? props.agentId
  const catalogResult = useAtomValue(catalogAtom)
  const catalogRetry = useAtomRefresh(catalogAtom)

  const wrap = (children: ReactNode) => (
    <SplitDetail
      title="Models"
      isListView={props.isListView}
      backTo="/settings/agents/$agentId"
      backParams={{ agentId: props.agentId }}
      backLabel={agentName}
      actions={
        <Button variant="outline" size="sm" render={<Link to="/models" />}>
          Model catalog
        </Button>
      }
    >
      {children}
    </SplitDetail>
  )

  return matchCached(catalogResult, {
    onInitial: () => wrap(<EmptyLine>Loading…</EmptyLine>),
    onFailure: failure => wrap(<PageError cause={failure.cause} onRetry={catalogRetry} />),
    onSuccess: catalog => (
      <CatalogOwner.Provider input={catalog}>
        <AgentRolesLoader agentId={props.agentId} wrap={wrap} />
      </CatalogOwner.Provider>
    ),
  })
}

function AgentRolesLoader(props: {
  readonly agentId: string
  readonly wrap: (children: ReactNode) => ReactNode
}) {
  const atom = rolesAtomFor(props.agentId)
  const result = useAtomValue(atom)
  const retry = useAtomRefresh(atom)

  return matchCached(result, {
    onInitial: () => props.wrap(<EmptyLine>Loading…</EmptyLine>),
    onFailure: failure => props.wrap(<PageError cause={failure.cause} onRetry={retry} />),
    onSuccess: roles => (
      <RolesOwner.Provider input={{ agentId: props.agentId, roles }} scopeKey={props.agentId}>
        {props.wrap(<AgentRoles />)}
      </RolesOwner.Provider>
    ),
  })
}

const NONE_MODEL = '\0none'
const encodeModel = (provider: string, model: string) => `${provider}/${model}`
const decodeModel = (value: string) => {
  if (value === NONE_MODEL) return null
  const slash = value.indexOf('/')
  return slash <= 0 ? null : ([value.slice(0, slash), value.slice(slash + 1)] as const)
}
const reasoningLevels: ReadonlyArray<Reasoning> = ['off', 'low', 'medium', 'high', 'xhigh', 'max']
const reasoningItems = reasoningLevels.map(level => ({ value: level, label: level }))

const modelCount = (providers: ReadonlyArray<ProviderModels>) =>
  providers.reduce((count, provider) => count + provider.models.length, 0)

function AgentRoles() {
  const rolesMachine = RolesOwner.useMachine()
  const { machine: catalogMachine } = useCatalog()
  const busy = AsyncResult.getOrElse(
    useMachineResult(AtomMachine.matches(rolesMachine, 'Action.Working')),
    () => false,
  )

  return (
    <MachineState machine={catalogMachine} path="">
      {({ value: catalogState }) => (
        <MachineState machine={rolesMachine} path="">
          {({ value }) =>
            modelCount(catalogState.catalog.providers) === 0 ? (
              <EmptyLine>
                No models available.{' '}
                <Link to="/providers" className="underline underline-offset-4">
                  Add a provider
                </Link>
              </EmptyLine>
            ) : (
              <Section title="Roles">
                <div className="divide-y divide-border/60">
                  <RoleRow
                    label="Main"
                    roleKey="main"
                    slot={value.roles.main}
                    catalog={catalogState.catalog}
                    busy={busy}
                  />
                  <RoleRow
                    label="Compaction"
                    roleKey="compaction"
                    slot={value.roles.compaction}
                    catalog={catalogState.catalog}
                    busy={busy}
                  />
                  <RoleRow
                    label="Utility"
                    roleKey="utility"
                    slot={value.roles.utility}
                    catalog={catalogState.catalog}
                    busy={busy}
                  />
                  <RoleRow
                    label="Decision"
                    roleKey="decision"
                    slot={value.roles.decision}
                    catalog={catalogState.catalog}
                    busy={busy}
                  />
                </div>
              </Section>
            )
          }
        </MachineState>
      )}
    </MachineState>
  )
}

const emptyLabel = (roleKey: 'main' | 'compaction' | 'utility' | 'decision') => {
  switch (roleKey) {
    case 'main':
      return 'Not set'
    case 'compaction':
      return 'Use main model'
    case 'utility':
    case 'decision':
      return 'None'
  }
}

function RoleRow(props: {
  readonly label: string
  readonly roleKey: 'main' | 'compaction' | 'utility' | 'decision'
  readonly slot: Slot | { readonly provider: string; readonly model: string } | null
  readonly catalog: ModelCatalog
  readonly busy: boolean
}) {
  const machine = RolesOwner.useMachine()
  const send = useAtomSet(machine.send)
  const isDecision = props.roleKey === 'decision'
  const options = props.catalog.providers
    .filter(provider => (isDecision ? provider.api === 'decision' : provider.api !== 'decision'))
    .flatMap(provider =>
      provider.models
        .filter(
          model =>
            model.enabled ||
            (props.slot !== null &&
              props.slot.provider === provider.id &&
              props.slot.model === model.id),
        )
        .map(model => ({ provider: provider.id, model: model.id })),
    )
  const value =
    props.slot === null ? NONE_MODEL : encodeModel(props.slot.provider, props.slot.model)
  const noneLabel = emptyLabel(props.roleKey)
  const modelItems = [
    { value: NONE_MODEL, label: noneLabel },
    ...options.map(option => ({
      value: encodeModel(option.provider, option.model),
      label: `${option.provider}/${option.model}`,
    })),
  ]
  const fallbackReasoning: Reasoning = props.roleKey === 'utility' ? 'low' : 'medium'
  const reasoning =
    props.slot !== null && 'reasoning' in props.slot ? props.slot.reasoning : fallbackReasoning

  const sendSlot = (modelValue: string, nextReasoning: Reasoning) => {
    const decoded = decodeModel(modelValue)
    if (isDecision) {
      send(
        RolesEvents.SetDecision({
          slot: decoded === null ? null : { provider: decoded[0], model: decoded[1] },
        }),
      )
      return
    }
    const slot: Slot | null =
      decoded === null
        ? null
        : { provider: decoded[0], model: decoded[1], reasoning: nextReasoning }
    if (props.roleKey === 'main') send(RolesEvents.SetMain({ slot }))
    else if (props.roleKey === 'compaction') send(RolesEvents.SetCompaction({ slot }))
    else if (props.roleKey === 'utility') send(RolesEvents.SetUtility({ slot }))
  }

  return (
    <FieldRow id={`agent-model-${props.roleKey}`} label={props.label}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <Select
            value={value}
            items={modelItems}
            disabled={props.busy}
            onValueChange={next => next !== null && sendSlot(next, reasoning)}
          >
            <SelectTrigger id={`agent-model-${props.roleKey}`} className="w-full">
              <SelectValue placeholder={noneLabel} />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {modelItems.map(option => (
                  <SelectItem key={option.value} value={option.value}>
                    <span
                      className={cn(
                        'min-w-0 truncate',
                        option.value === NONE_MODEL && 'text-muted-foreground',
                      )}
                    >
                      {option.label}
                    </span>
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
        {isDecision ? null : (
          <div className="w-28 shrink-0">
            <Select
              value={props.slot === null ? null : reasoning}
              items={reasoningItems}
              disabled={props.busy || props.slot === null}
              onValueChange={next => {
                const parsed = reasoningLevels.find(option => option === next)
                if (parsed !== undefined && props.slot !== null) sendSlot(value, parsed)
              }}
            >
              <SelectTrigger
                className="w-full"
                aria-label={`${props.label} reasoning`}
                disabled={props.busy || props.slot === null}
              >
                <SelectValue placeholder="—" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {reasoningItems.map(option => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        )}
      </div>
    </FieldRow>
  )
}
