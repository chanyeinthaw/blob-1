import type { ProviderFormProps } from '~/features/providers/ProvidersPage'
import type { ModelInfo, ModelsPayload, ProviderApi, Reasoning } from '@blob-1/contracts'
import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { MachineState } from '@typeonce/effect-machine-react'
import { ChevronDown, Plus, X } from 'lucide-react'
import { useCallback, useContext, useEffect, useState } from 'react'

import {
  columnClassName,
  EmptyLine,
  Page,
  PageError,
  panelClassName,
  tableRowHoverClassName,
} from '~/components/layout/Page'
import {
  PanelNavigation,
  PanelToolbar,
  ToolbarFilter,
  ToolbarTarget,
} from '~/components/layout/PanelToolbar'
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
  ProviderForm,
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
  'h-full rounded-[7px] px-3 text-[14px] font-medium text-muted-foreground hover:bg-transparent hover:text-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-[var(--shadow-card)] md:rounded-[6px] md:px-2.5 md:text-[12px]'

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
    ? '@xl:grid-cols-[minmax(0,1fr)_104px_132px_56px_52px]'
    : '@xl:grid-cols-[minmax(0,1fr)_132px_56px_52px]'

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

type ModelsTab = 'models' | 'providers' | 'roles'

export interface ModelsPageProps {
  readonly initialTab?: ModelsTab | undefined
  readonly enabled?: boolean | undefined
  readonly onFinish?: (() => void) | undefined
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
        <ModelsContent {...props} />
      </ModelsOwner.Provider>
    ),
  })
}

const stepLabels = { providers: 'Choose models', models: 'Assign roles', roles: 'Start chatting' }
function setupStep(models: ModelsPayload, selected: ModelsPageProps['initialTab'], setup: boolean) {
  const choices = models.providers.filter(p => p.api !== 'decision').flatMap(p => p.models)
  const first = setup && !models.providers.length
  const tab = selected ?? (setup && !choices.length ? 'providers' : 'models')
  const canAdvance =
    tab === 'roles'
      ? !!models.main
      : tab === 'models'
        ? choices.some(m => m.enabled)
        : choices.length > 0
  return { first, tab, canAdvance }
}
interface SetupFooterProps {
  readonly tab: keyof typeof stepLabels
  readonly disabled: boolean
  readonly onFinish: () => void
  readonly onSelect: (tab: keyof typeof stepLabels) => void
}
function SetupFooter({ tab, disabled, onFinish, onSelect }: SetupFooterProps) {
  return (
    <footer className="flex justify-end border-t px-5 py-4">
      <Button
        disabled={disabled}
        onClick={tab === 'roles' ? onFinish : () => onSelect(tab === 'models' ? 'roles' : 'models')}
      >
        {stepLabels[tab]}
      </Button>
    </footer>
  )
}
interface ModelsTabToggleProps {
  readonly tab: ModelsTab
  readonly onSelectTab: (tab: ModelsTab) => void
  readonly className?: string | undefined
}

function ModelsTabToggle({ tab, onSelectTab, className }: ModelsTabToggleProps) {
  return (
    <ToggleGroup
      aria-label="Model settings"
      spacing={1}
      value={[tab]}
      onValueChange={values => {
        const next = values[0]
        if (next === 'models' || next === 'providers' || next === 'roles') onSelectTab(next)
      }}
      className={cn(
        'h-10 rounded-[10px] bg-secondary p-1 md:h-7 md:rounded-[8px] md:p-0.5',
        className,
      )}
    >
      <ToggleGroupItem value="providers" className={toggleItemClassName}>
        Providers
      </ToggleGroupItem>
      <ToggleGroupItem value="models" className={toggleItemClassName}>
        Models
      </ToggleGroupItem>
      <ToggleGroupItem value="roles" className={toggleItemClassName}>
        Roles
      </ToggleGroupItem>
    </ToggleGroup>
  )
}

interface ModelsToolbarProps {
  readonly tab: ModelsTab
  readonly hideTabsOnMobile?: boolean | undefined
  readonly providerIds: ReadonlyArray<string>
  readonly search: string
  readonly providerFilter: string
  readonly enabledFilter: boolean | undefined
  readonly onSelectTab: (tab: ModelsTab) => void
  readonly onAddProvider: () => void
  readonly onSearchChange: (value: string) => void
  readonly onProviderFilterChange: (value: string) => void
  readonly onClearEnabled: () => void
}

function ModelsToolbar(props: ModelsToolbarProps) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <ModelsTabToggle
        tab={props.tab}
        onSelectTab={props.onSelectTab}
        className={props.hideTabsOnMobile ? 'hidden md:flex' : undefined}
      />
      {props.tab === 'providers' && (
        <Button type="button" size="sm" className="ml-auto" onClick={props.onAddProvider}>
          <Plus /> Add provider
        </Button>
      )}
      {props.tab === 'models' && (
        <div className="ml-auto flex min-w-0 items-center gap-1.5">
          {props.enabledFilter !== undefined && (
            <Button type="button" variant="secondary" size="sm" onClick={props.onClearEnabled}>
              {props.enabledFilter ? 'Enabled' : 'Disabled'}
              <X />
            </Button>
          )}
          <ToolbarFilter
            label="Filter models"
            value={props.search}
            onChange={props.onSearchChange}
            active={props.providerFilter !== ''}
          >
            {props.providerIds.length > 1 ? (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button type="button" variant="outline" size="sm">
                      {props.providerFilter || 'All providers'}
                      <ChevronDown data-icon="inline-end" className="text-muted-foreground" />
                    </Button>
                  }
                />
                <DropdownMenuContent align="end">
                  <DropdownMenuRadioGroup
                    value={props.providerFilter || ALL}
                    onValueChange={v => props.onProviderFilterChange(v === ALL ? '' : v)}
                  >
                    <DropdownMenuRadioItem value={ALL}>All providers</DropdownMenuRadioItem>
                    {props.providerIds.map(id => (
                      <DropdownMenuRadioItem key={id} value={id}>
                        {id}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </ToolbarFilter>
        </div>
      )}
    </div>
  )
}

function ModelsContent(props: ModelsPageProps) {
  const toolbarTarget = useContext(ToolbarTarget)
  const machine = ModelsOwner.useMachine()
  const send = useAtomSet(machine.send)
  const refresh = useCallback(() => send(ModelsEvents.Refresh()), [send])
  const [selected, setTab] = useState(props.initialTab)
  const [search, setSearch] = useState('')
  const [providerFilter, setProviderFilter] = useState('')
  const [enabledFilter, setEnabledFilter] = useState(props.enabled)
  const setup = !!props.onFinish
  const submit: ProviderFormProps['onSubmit'] = draft =>
    send(ModelsEvents.SubmitAddProvider({ draft }))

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

        const { tab, first, canAdvance } = setupStep(value.models, selected, setup)
        if (first)
          return (
            <div className="overflow-auto p-5 sm:p-6">
              <h2 className="mb-4 font-semibold text-base">Connect a provider</h2>
              <ProviderForm saving={addSaving} error={addError} onSubmit={submit} />
            </div>
          )
        const navControls = (
          <ModelsToolbar
            tab={tab}
            hideTabsOnMobile={Boolean(toolbarTarget)}
            providerIds={value.models.providers.map(p => p.id)}
            search={search}
            providerFilter={providerFilter}
            enabledFilter={enabledFilter}
            onSelectTab={setTab}
            onAddProvider={() => send(ModelsEvents.OpenAddProvider())}
            onSearchChange={setSearch}
            onProviderFilterChange={setProviderFilter}
            onClearEnabled={() => setEnabledFilter(undefined)}
          />
        )
        return (
          <div className={cn(panelClassName, 'flex-col overflow-hidden')}>
            {toolbarTarget ? (
              <>
                <PanelToolbar>{navControls}</PanelToolbar>
                <div className="shrink-0 border-b border-border/70 px-4 py-2.5 md:hidden">
                  <ModelsTabToggle
                    tab={tab}
                    onSelectTab={setTab}
                    className="grid w-full grid-cols-3"
                  />
                </div>
              </>
            ) : (
              <PanelNavigation>{navControls}</PanelNavigation>
            )}
            <div
              className={cn(
                'scrollbar-gutter-both min-h-0 flex-1 overflow-auto',
                tab === 'roles' ? 'px-5 py-5 md:px-8 md:py-6' : 'px-4 pt-2 pb-10 md:px-6',
              )}
            >
              {tab === 'models' && (
                <ModelCatalogSection
                  data={value.models}
                  search={search}
                  providerFilter={providerFilter}
                  enabled={enabledFilter}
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
              )}
              {tab === 'providers' && (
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
              {tab === 'roles' && (
                <div className={cn('mx-auto w-full', columnClassName.form)}>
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
              )}
            </div>
            {props.onFinish && (
              <SetupFooter
                tab={tab}
                disabled={busy || !canAdvance}
                onFinish={props.onFinish}
                onSelect={setTab}
              />
            )}
            <AddProviderDialog
              key={String(addOpen)}
              open={addOpen}
              saving={addSaving}
              error={addError}
              onClose={() => send(ModelsEvents.CloseAddProvider())}
              onSubmit={submit}
            />
            <EditProviderKeyDialog
              key={'key-' + String(keyProvider !== null)}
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
  readonly search: string
  readonly providerFilter: string
  readonly enabled?: boolean | undefined
  readonly data: ModelsPayload
  readonly onToggleEnabled: (provider: string, model: string, enabled: boolean) => void
  readonly onToggleImages: (provider: string, model: string, images: boolean) => void
  readonly onSetLimit: (provider: string, model: string, limit: number | null) => void
}

function ModelCatalogSection(props: ModelCatalogSectionProps) {
  const { search, providerFilter, enabled } = props
  const filterKey = `${search}\0${providerFilter}\0${String(enabled)}`
  const [pagination, setPagination] = useState({ key: filterKey, count: PAGE_SIZE })
  const visibleCount = pagination.key === filterKey ? pagination.count : PAGE_SIZE

  const allEntries: ReadonlyArray<CatalogEntry> = props.data.providers.flatMap(provider =>
    provider.models.map(info => ({ provider: provider.id, api: provider.api, info })),
  )
  const providerIds = props.data.providers.map(p => p.id)
  const showProvider = providerFilter === '' && providerIds.length > 1
  const needle = search.trim().toLowerCase()
  const matched = allEntries.filter(
    entry =>
      (enabled === undefined || entry.info.enabled === enabled) &&
      (providerFilter === '' || entry.provider === providerFilter) &&
      (needle === '' || `${entry.info.id} ${entry.provider}`.toLowerCase().includes(needle)),
  )
  const shown = matched.slice(0, visibleCount)

  return (
    <div>
      {allEntries.length === 0 ? (
        <EmptyLine>Add a provider and refresh models first.</EmptyLine>
      ) : matched.length === 0 ? (
        <EmptyLine>No models match.</EmptyLine>
      ) : (
        <div className="@container">
          <div
            className={cn(
              'hidden h-9 items-center gap-x-3 border-b border-border text-[12px] font-medium text-muted-foreground @xl:grid',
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
                  '-mx-2 grid grid-cols-[1fr_auto_auto] items-center gap-x-4 gap-y-2.5 rounded-[10px] px-3 py-3.5 @xl:min-h-11 @xl:gap-x-3 @xl:gap-y-2 @xl:rounded-[6px] @xl:px-2 @xl:py-1.5',
                  gridClassName(showProvider),
                  tableRowHoverClassName,
                )}
              >
                <span
                  className={cn(
                    'col-span-full truncate font-mono text-[15px] font-medium @xl:col-auto @xl:text-xs',
                    entry.info.enabled ? 'text-foreground' : 'text-muted-foreground',
                  )}
                >
                  {entry.info.id}
                </span>
                {showProvider ? (
                  <span className="col-span-full truncate text-[13px] text-muted-foreground @xl:col-auto @xl:text-xs">
                    {entry.provider}
                  </span>
                ) : null}
                <ContextInput
                  key={`${entry.provider}/${entry.info.id}:${entry.info.limit ?? 'none'}`}
                  info={entry.info}
                  onCommit={limit => props.onSetLimit(entry.provider, entry.info.id, limit)}
                />
                <div className="flex flex-col items-center gap-2 @xl:items-end">
                  <span className="text-[13px] text-muted-foreground @xl:hidden">Images</span>
                  <Switch
                    aria-label={`Images for ${entry.info.id}`}
                    checked={entry.info.images}
                    onCheckedChange={v => props.onToggleImages(entry.provider, entry.info.id, v)}
                  />
                </div>
                <div className="flex flex-col items-center gap-2 @xl:items-end">
                  <span className="text-[13px] text-muted-foreground @xl:hidden">Enabled</span>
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
                onClick={() => setPagination({ key: filterKey, count: visibleCount + PAGE_SIZE })}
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
    <div className="flex min-w-0 flex-col gap-1.5 @xl:items-end @xl:gap-1">
      <span className="text-[13px] text-muted-foreground @xl:hidden">Context limit</span>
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
          'h-10 w-full max-w-[140px] px-3 text-right font-mono text-[15px] tabular-nums @xl:h-7 @xl:w-[116px] @xl:px-2.5 @xl:text-xs',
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
