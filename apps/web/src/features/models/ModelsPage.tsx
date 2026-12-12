import type { ModelInfo, ModelsPayload, ProviderApi, Reasoning } from '@blob-1/contracts'
import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { MachineState } from '@typeonce/effect-machine-react'
import { ChevronDown, Plus, Search, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import {
  EmptyLine,
  Page,
  PageError,
  panelClassName,
  tableRowHoverClassName,
} from '~/components/layout/Page'
import { Picker } from '~/components/Picker'
import { Button } from '~/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu'
import { Input } from '~/components/ui/input'
import { Label } from '~/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'
import { Switch } from '~/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '~/components/ui/toggle-group'
import {
  AddProviderDialog,
  EditProviderKeyDialog,
  ProvidersTable,
} from '~/features/providers/ProvidersPage'
import { MachineAtoms } from '~/lib/runtime'
import { createPersistentMachineContext } from '~/lib/shellMachines'
import { matchCached, useChangeRefresh } from '~/lib/useBackgroundRefresh'
import { cn } from '~/lib/utils'

import { ModelsEvents, type ModelsInput, ModelsMachine } from './modelsMachine'
import { modelsPageAtom } from './modelsState'

const ModelsOwner = createPersistentMachineContext(
  'models',
  ({ input }: { readonly input: ModelsInput }) => MachineAtoms.make(ModelsMachine, input),
)

const REASONING_LEVELS: ReadonlyArray<Reasoning> = ['off', 'low', 'medium', 'high', 'xhigh', 'max']
const PAGE_SIZE = 25
const ALL = '\0all'
const NONE_MODEL = '\0none'

const toggleItemClassName =
  'h-full rounded-full px-3 text-muted-foreground hover:bg-transparent hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm'

function isReasoning(value: string): value is Reasoning {
  return (
    value === 'off' ||
    value === 'low' ||
    value === 'medium' ||
    value === 'high' ||
    value === 'xhigh' ||
    value === 'max'
  )
}

function splitModelKey(key: string) {
  const slash = key.indexOf('/')
  return { provider: key.slice(0, slash), model: key.slice(slash + 1) }
}

interface CatalogEntry {
  readonly provider: string
  readonly api: ProviderApi
  readonly info: ModelInfo
}

const gridClassName = (showProvider: boolean) =>
  showProvider
    ? 'sm:grid-cols-[minmax(0,1fr)_104px_132px_56px_52px]'
    : 'sm:grid-cols-[minmax(0,1fr)_132px_56px_52px]'

function parseContextLimit(input: string): number | null | undefined {
  const trimmed = input.trim().replace(/,/g, '')
  if (trimmed === '') return null
  const match = /^(\d+)([kKmM])?$/.exec(trimmed)
  if (!match) return undefined
  const base = Number(match[1])
  if (!Number.isSafeInteger(base) || base <= 0) return undefined
  const unit = match[2]?.toLowerCase()
  const multiplier = unit === 'm' ? 1_000_000 : unit === 'k' ? 1_000 : 1
  const total = base * multiplier
  return Number.isSafeInteger(total) && total > 0 ? total : undefined
}

export interface ModelsPageProps {
  readonly initialTab?: 'models' | 'providers' | undefined
}

export function ModelsPage(props: ModelsPageProps) {
  const result = useAtomValue(modelsPageAtom)
  const retry = useAtomRefresh(modelsPageAtom)
  return matchCached(result, {
    onInitial: () => (
      <Page title="Models" width="wide">
        <EmptyLine>Loading…</EmptyLine>
      </Page>
    ),
    onFailure: failure => (
      <Page title="Models" width="wide">
        <PageError cause={failure.cause} onRetry={retry} />
      </Page>
    ),
    onSuccess: value => (
      <ModelsOwner.Provider input={value}>
        <ModelsContent initialTab={props.initialTab} />
      </ModelsOwner.Provider>
    ),
  })
}

function ModelsContent(props: ModelsPageProps) {
  const machine = ModelsOwner.useMachine()
  const send = useAtomSet(machine.send)
  const refresh = useCallback(() => send(ModelsEvents.Refresh()), [send])
  const [tab, setTab] = useState<'models' | 'providers'>(props.initialTab ?? 'models')

  useEffect(() => {
    refresh()
  }, [refresh])
  useChangeRefresh('models', refresh)

  return (
    <MachineState machine={machine} path="">
      {({ value, states }) => {
        const busy = states.Action.state.path !== 'Action.Idle'
        const addState = states.AddProvider.state
        const addOpen = addState.path !== 'AddProvider.Closed'
        const addSaving = addState.path === 'AddProvider.Submitting'
        const addError = addState.path === 'AddProvider.Open' ? addState.value.error : null

        const keyState = states.KeyDialog.state
        const keyProvider = keyState.path === 'KeyDialog.Closed' ? null : keyState.value.provider
        const keySaving = keyState.path === 'KeyDialog.Submitting'
        const keyError = keyState.path === 'KeyDialog.Open' ? keyState.value.error : null

        return (
          <div className={cn(panelClassName, 'flex-col overflow-hidden md:flex-row')}>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-5 pt-6 pb-2 sm:px-8">
                <div className="flex items-center gap-4">
                  <h1 className="text-xl font-semibold tracking-tight">Models</h1>
                  <ToggleGroup
                    aria-label="Models view"
                    spacing={1}
                    value={[tab]}
                    onValueChange={values => {
                      const next = values[0]
                      if (next === 'models' || next === 'providers') setTab(next)
                    }}
                    className="h-9 rounded-full bg-muted p-[3px] md:h-8"
                  >
                    <ToggleGroupItem value="models" className={toggleItemClassName}>
                      Models
                    </ToggleGroupItem>
                    <ToggleGroupItem value="providers" className={toggleItemClassName}>
                      Providers
                    </ToggleGroupItem>
                  </ToggleGroup>
                </div>
                {tab === 'providers' ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => send(ModelsEvents.OpenAddProvider())}
                  >
                    <Plus data-icon="inline-start" />
                    Add provider
                  </Button>
                ) : null}
              </header>

              <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-4 pb-6 sm:px-8">
                {tab === 'models' ? (
                  <ModelCatalogSection
                    data={value.models}
                    onToggleEnabled={(provider, model, enabled) =>
                      send(ModelsEvents.SetEnabled({ provider, model, enabled }))
                    }
                    onToggleImages={(provider, model, images) =>
                      send(ModelsEvents.SetImages({ provider, model, images }))
                    }
                    onSetLimit={(provider, model, limit) =>
                      send(ModelsEvents.SetLimit({ provider, model, limit }))
                    }
                  />
                ) : (
                  <ProvidersTable
                    providers={value.providers}
                    refreshingId={value.refreshingProviderId}
                    busy={busy}
                    onChangeApi={(id, api) => send(ModelsEvents.SetProviderApi({ id, api }))}
                    onRefresh={id => send(ModelsEvents.RefreshProvider({ id }))}
                    onEditKey={provider => send(ModelsEvents.OpenKeyDialog({ provider }))}
                    onRemove={id => send(ModelsEvents.RemoveProvider({ id }))}
                  />
                )}
              </div>
            </div>

            <aside className="flex shrink-0 flex-col border-t border-border bg-card/40 md:w-80 md:overflow-y-auto md:border-t-0 md:border-l lg:w-96">
              <div className="flex shrink-0 items-center px-5 pt-6 pb-2">
                <h2 className="text-base font-semibold tracking-tight">Roles</h2>
              </div>
              <div className="px-5 pt-4 pb-6">
                <ModelRolesPanel
                  data={value.models}
                  onSetMain={(provider, model, reasoning) =>
                    send(ModelsEvents.SetMain({ provider, model, reasoning }))
                  }
                  onSetCompaction={pair => send(ModelsEvents.SetCompaction(pair))}
                  onSetUtility={pair => send(ModelsEvents.SetUtility(pair))}
                  onSetDecision={pair => send(ModelsEvents.SetDecision(pair))}
                />
              </div>
            </aside>

            <AddProviderDialog
              key={String(addOpen)}
              open={addOpen}
              saving={addSaving}
              error={addError}
              onClose={() => send(ModelsEvents.CloseAddProvider())}
              onSubmit={draft => send(ModelsEvents.SubmitAddProvider({ draft }))}
            />

            <EditProviderKeyDialog
              key={keyProvider?.id ?? 'none'}
              provider={keyProvider}
              saving={keySaving}
              error={keyError}
              onClose={() => send(ModelsEvents.CloseKeyDialog())}
              onSubmit={apiKey => send(ModelsEvents.SubmitKey({ apiKey }))}
            />
          </div>
        )
      }}
    </MachineState>
  )
}

interface ModelRolesPanelProps {
  readonly data: ModelsPayload
  readonly onSetMain: (provider: string, model: string, reasoning: Reasoning) => void
  readonly onSetCompaction: (pair: {
    readonly provider?: string
    readonly model?: string
    readonly reasoning?: Reasoning
  }) => void
  readonly onSetUtility: (pair: {
    readonly provider?: string
    readonly model?: string
    readonly reasoning?: Reasoning
  }) => void
  readonly onSetDecision: (pair: { readonly provider?: string; readonly model?: string }) => void
}

interface PickerItem {
  readonly value: string
  readonly label: string
  readonly hint: string | null
  readonly group: string | null
}

function withCurrent(
  options: ReadonlyArray<PickerItem>,
  current: string,
): ReadonlyArray<PickerItem> {
  if (!current || current === NONE_MODEL || options.some(o => o.value === current)) return options
  const { provider, model } = splitModelKey(current)
  return [
    { value: current, label: model, hint: `${provider} (disabled)`, group: provider },
    ...options,
  ]
}

interface ReasoningSelectProps {
  readonly id: string
  readonly label: string
  readonly value: Reasoning
  readonly disabled?: boolean
  readonly onChange: (reasoning: Reasoning) => void
}

function ReasoningSelect(props: ReasoningSelectProps) {
  return (
    <Select
      value={props.value}
      disabled={props.disabled ?? false}
      onValueChange={v => {
        if (v && isReasoning(v)) props.onChange(v)
      }}
    >
      <SelectTrigger aria-label={props.label} id={props.id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {REASONING_LEVELS.map(level => (
          <SelectItem key={level} value={level}>
            {level}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function ModelRolesPanel(props: ModelRolesPanelProps) {
  const llmOptions: ReadonlyArray<PickerItem> = props.data.providers
    .filter(p => p.api !== 'decision')
    .flatMap(p =>
      p.models
        .filter(m => m.enabled)
        .map(m => ({
          value: `${p.id}/${m.id}`,
          label: m.id,
          hint: p.id,
          group: p.id,
        })),
    )

  const decisionBase: ReadonlyArray<PickerItem> = props.data.providers
    .filter(p => p.api === 'decision')
    .flatMap(p =>
      p.models
        .filter(m => m.enabled)
        .map(m => ({
          value: `${p.id}/${m.id}`,
          label: m.id,
          hint: p.id,
          group: p.id,
        })),
    )

  const mainValue = props.data.main ? `${props.data.main.provider}/${props.data.main.model}` : ''
  const compactionValue = props.data.compaction
    ? `${props.data.compaction.provider}/${props.data.compaction.model}`
    : NONE_MODEL
  const utilityValue = props.data.utility
    ? `${props.data.utility.provider}/${props.data.utility.model}`
    : NONE_MODEL
  const decisionValue = props.data.decision
    ? `${props.data.decision.provider}/${props.data.decision.model}`
    : NONE_MODEL

  const compactionOptions = [
    { value: NONE_MODEL, label: 'Same as main', hint: null, group: null },
    ...withCurrent(llmOptions, compactionValue),
  ]
  const utilityOptions = [
    { value: NONE_MODEL, label: 'None', hint: null, group: null },
    ...withCurrent(llmOptions, utilityValue),
  ]
  const decisionOptions = [
    { value: NONE_MODEL, label: 'None', hint: null, group: null },
    ...withCurrent(decisionBase, decisionValue),
  ]

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="role-main" className="text-xs font-medium text-muted-foreground">
          Main
        </Label>
        <Picker
          id="role-main"
          placeholder="Choose main model"
          value={mainValue}
          options={withCurrent(llmOptions, mainValue)}
          onChange={v => {
            if (!v) return
            const { provider, model } = splitModelKey(v)
            props.onSetMain(provider, model, props.data.main?.reasoning ?? 'medium')
          }}
        />
        <ReasoningSelect
          id="role-main-reasoning"
          label="Main reasoning"
          value={props.data.main?.reasoning ?? 'medium'}
          disabled={!mainValue}
          onChange={reasoning => {
            if (!mainValue) return
            const { provider, model } = splitModelKey(mainValue)
            props.onSetMain(provider, model, reasoning)
          }}
        />
      </div>

      <div className="h-px bg-border" />

      <div className="space-y-1.5">
        <Label htmlFor="role-compaction" className="text-xs font-medium text-muted-foreground">
          Compaction
        </Label>
        <Picker
          id="role-compaction"
          placeholder="Same as main"
          value={compactionValue}
          options={compactionOptions}
          onChange={v => {
            if (v === NONE_MODEL) {
              props.onSetCompaction({})
              return
            }
            const { provider, model } = splitModelKey(v)
            props.onSetCompaction({
              provider,
              model,
              reasoning: props.data.compaction?.reasoning ?? 'medium',
            })
          }}
        />
        {props.data.compaction !== null ? (
          <ReasoningSelect
            id="role-compaction-reasoning"
            label="Compaction reasoning"
            value={props.data.compaction.reasoning}
            onChange={reasoning => {
              if (!props.data.compaction) return
              props.onSetCompaction({
                provider: props.data.compaction.provider,
                model: props.data.compaction.model,
                reasoning,
              })
            }}
          />
        ) : null}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="role-utility" className="text-xs font-medium text-muted-foreground">
          Utility
        </Label>
        <Picker
          id="role-utility"
          placeholder="None"
          value={utilityValue}
          options={utilityOptions}
          onChange={v => {
            if (v === NONE_MODEL) {
              props.onSetUtility({})
              return
            }
            const { provider, model } = splitModelKey(v)
            props.onSetUtility({
              provider,
              model,
              reasoning: props.data.utility?.reasoning ?? 'off',
            })
          }}
        />
        {props.data.utility !== null ? (
          <ReasoningSelect
            id="role-utility-reasoning"
            label="Utility reasoning"
            value={props.data.utility.reasoning}
            onChange={reasoning => {
              if (!props.data.utility) return
              props.onSetUtility({
                provider: props.data.utility.provider,
                model: props.data.utility.model,
                reasoning,
              })
            }}
          />
        ) : null}
      </div>

      {decisionOptions.length > 1 ? (
        <div className="space-y-1.5">
          <Label htmlFor="role-decision" className="text-xs font-medium text-muted-foreground">
            Decision
          </Label>
          <Picker
            id="role-decision"
            placeholder="None"
            value={decisionValue}
            options={decisionOptions}
            onChange={v => props.onSetDecision(v === NONE_MODEL ? {} : splitModelKey(v))}
          />
        </div>
      ) : null}
    </div>
  )
}

interface ModelCatalogSectionProps {
  readonly data: ModelsPayload
  readonly onToggleEnabled: (provider: string, model: string, enabled: boolean) => void
  readonly onToggleImages: (provider: string, model: string, images: boolean) => void
  readonly onSetLimit: (provider: string, model: string, limit: number | null) => void
}

function ModelCatalogSection(props: ModelCatalogSectionProps) {
  const [search, setSearch] = useState('')
  const [providerFilter, setProviderFilter] = useState('')
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)

  const allEntries: ReadonlyArray<CatalogEntry> = props.data.providers.flatMap(provider =>
    provider.models.map(info => ({ provider: provider.id, api: provider.api, info })),
  )
  const providerIds = props.data.providers.map(p => p.id)
  const showProvider = providerFilter === '' && providerIds.length > 1
  const needle = search.trim().toLowerCase()
  const matched = allEntries.filter(
    entry =>
      (providerFilter === '' || entry.provider === providerFilter) &&
      (needle === '' || `${entry.info.id} ${entry.provider}`.toLowerCase().includes(needle)),
  )
  const shown = matched.slice(0, visibleCount)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="Filter models"
            placeholder="Filter models"
            value={search}
            onChange={e => {
              setSearch(e.target.value)
              setVisibleCount(PAGE_SIZE)
            }}
            className="h-8 pr-7 pl-8 text-xs"
          />
          {search ? (
            <button
              type="button"
              aria-label="Clear filter"
              onClick={() => setSearch('')}
              className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          ) : null}
        </div>
        {providerIds.length > 1 ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button type="button" variant="outline" size="sm">
                  {providerFilter || 'All providers'}
                  <ChevronDown data-icon="inline-end" className="text-muted-foreground" />
                </Button>
              }
            />
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup
                value={providerFilter || ALL}
                onValueChange={v => {
                  setProviderFilter(v === ALL ? '' : v)
                  setVisibleCount(PAGE_SIZE)
                }}
              >
                <DropdownMenuRadioItem value={ALL}>All providers</DropdownMenuRadioItem>
                {providerIds.map(id => (
                  <DropdownMenuRadioItem key={id} value={id}>
                    {id}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

      {allEntries.length === 0 ? (
        <EmptyLine>Add a provider and refresh models first.</EmptyLine>
      ) : matched.length === 0 ? (
        <EmptyLine>No models match.</EmptyLine>
      ) : (
        <div>
          <div
            className={cn(
              'hidden h-10 items-center gap-x-3 border-b border-border px-2 text-sm font-medium text-muted-foreground sm:grid',
              gridClassName(showProvider),
            )}
          >
            <span>Model</span>
            {showProvider ? <span>Provider</span> : null}
            <span className="text-right">Context</span>
            <span className="text-right">Images</span>
            <span className="text-right">On</span>
          </div>
          <ul className="flex flex-col divide-y">
            {shown.map(entry => (
              <li
                key={`${entry.provider}/${entry.info.id}`}
                className={cn(
                  'grid grid-cols-1 items-center gap-x-3 gap-y-1.5 px-2 py-2 sm:min-h-11',
                  gridClassName(showProvider),
                  tableRowHoverClassName,
                )}
              >
                <span
                  className={cn(
                    'truncate font-mono text-xs font-medium',
                    entry.info.enabled ? 'text-foreground' : 'text-muted-foreground',
                  )}
                >
                  {entry.info.id}
                </span>
                {showProvider ? (
                  <span className="truncate text-xs text-muted-foreground">{entry.provider}</span>
                ) : null}
                <ContextInput
                  key={`${entry.provider}/${entry.info.id}:${entry.info.limit ?? 'none'}`}
                  info={entry.info}
                  onCommit={limit => props.onSetLimit(entry.provider, entry.info.id, limit)}
                />
                <div className="flex sm:justify-end">
                  <Switch
                    aria-label={`Images for ${entry.info.id}`}
                    checked={entry.info.images}
                    onCheckedChange={v => props.onToggleImages(entry.provider, entry.info.id, v)}
                  />
                </div>
                <div className="flex sm:justify-end">
                  <Switch
                    aria-label={`Enable ${entry.info.id}`}
                    checked={entry.info.enabled}
                    onCheckedChange={v => props.onToggleEnabled(entry.provider, entry.info.id, v)}
                  />
                </div>
              </li>
            ))}
          </ul>
          {matched.length > shown.length ? (
            <div className="mt-3 flex justify-center">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setVisibleCount(c => c + PAGE_SIZE)}
              >
                Show more ({matched.length - shown.length} remaining)
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  )
}

interface ContextInputProps {
  readonly info: ModelInfo
  readonly onCommit: (limit: number | null) => void
}

function ContextInput(props: ContextInputProps) {
  const { info } = props
  const saved = info.limit === null ? '' : String(info.limit)
  const [value, setValue] = useState(saved)
  const [invalid, setInvalid] = useState(false)

  const parsed = parseContextLimit(value)
  const capped =
    parsed !== undefined && parsed !== null && info.context !== null && parsed > info.context

  const commit = () => {
    const next = parseContextLimit(value)
    if (next === undefined) {
      setInvalid(true)
      return
    }
    setInvalid(false)
    if (next !== info.limit) {
      props.onCommit(next)
    }
  }

  return (
    <div className="flex shrink-0 flex-col sm:items-end">
      <Input
        aria-label={`Context limit for ${info.id}`}
        aria-invalid={invalid}
        inputMode="numeric"
        placeholder={info.context === null ? '—' : String(info.context)}
        value={value}
        onChange={e => {
          setValue(e.target.value)
          if (invalid) setInvalid(false)
        }}
        onKeyDown={e => {
          if (e.key === 'Enter') {
            e.preventDefault()
            commit()
          } else if (e.key === 'Escape') {
            setValue(saved)
            setInvalid(false)
          }
        }}
        onBlur={commit}
        className={cn(
          'h-8 w-[120px] px-2.5 text-right font-mono text-xs tabular-nums sm:h-7 sm:w-[116px]',
          value === '' ? 'bg-secondary/70' : 'bg-secondary',
        )}
      />
      {invalid ? (
        <span className="mt-1 text-right text-[11px] text-destructive">Positive integer</span>
      ) : capped ? (
        <span className="mt-1 text-right text-[11px] text-muted-foreground">
          Max {info.context?.toLocaleString()}
        </span>
      ) : null}
    </div>
  )
}
