import { ModelsPayload, Reasoning } from '@blob-1/contracts'
import { Html } from 'effect/ui/html'
import {
  ArchiveIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  type IconRenderer,
} from '~/components/icons'
import { lineIcon } from '~/components/Icon'
import { Picker, type PickerOption } from '~/components/Picker'
import { providerLabel, providerName } from '~/components/ProviderIcon'
import { Select } from '~/components/ui/Select'
import { ROLE_NOTES } from '~/features/setup/SetupPage'
import { cn } from '~/lib/utils'
import { ModelsMessage } from './modelsMessages'

const REASONING_LEVELS: ReadonlyArray<Reasoning> = ['off', 'low', 'medium', 'high', 'xhigh', 'max']

const REASONING_LABELS = {
  off: 'Off',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
} satisfies Record<Reasoning, string>

const REASONING_ITEMS = REASONING_LEVELS.map(v => ({ value: v, label: REASONING_LABELS[v] }))

const NONE_MODEL = '\0none'

function isReasoning(v: string): v is Reasoning {
  return (
    v === 'off' || v === 'low' || v === 'medium' || v === 'high' || v === 'xhigh' || v === 'max'
  )
}

function splitModelKey(key: string) {
  const slash = key.indexOf('/')
  return { provider: key.slice(0, slash), model: key.slice(slash + 1) }
}

function withCurrentOption(
  options: ReadonlyArray<PickerOption>,
  current: string | null,
): ReadonlyArray<PickerOption> {
  if (!current || current === NONE_MODEL || options.some(o => o.value === current)) return options
  const { provider, model } = splitModelKey(current)
  return [{ value: current, label: model, hint: provider, group: provider }, ...options]
}

const ROLE_ROW_CLASS =
  'flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between'

type RoleMutationKind = 'setMain' | 'setCompaction' | 'setUtility' | 'setDecision'

interface RoleSlot {
  readonly provider: string
  readonly model: string
  readonly reasoning?: Reasoning
}

function buildRoleChangeMessage(
  kind: RoleMutationKind,
  allowNone: boolean,
  reasoning: Reasoning,
  next: string | null,
) {
  if (!next || (allowNone && next === NONE_MODEL)) {
    if (!allowNone || kind === 'setMain') return undefined
    return ModelsMessage.RunMutation({ mutation: { kind } })
  }
  const { provider, model } = splitModelKey(next)
  const mutation =
    kind === 'setDecision'
      ? ({ kind: 'setDecision', provider, model } as const)
      : ({ kind, provider, model, reasoning } as const)
  return ModelsMessage.RunMutation({ mutation })
}

function renderRoleBadge(
  h: Html.H<typeof ModelsMessage.Type>,
  icon: IconRenderer,
  primary: boolean,
) {
  return h.div
    .class(
      cn(
        'grid size-8 shrink-0 place-items-center rounded-lg',
        primary ? 'bg-primary/10 text-primary' : 'bg-secondary text-muted-foreground',
      ),
    )
    .children(icon(h, { className: 'size-4' }))
}

function renderRoleReasoningSelect(
  h: Html.H<typeof ModelsMessage.Type>,
  opts: {
    readonly keyPrefix: string
    readonly label: string
    readonly kind: RoleMutationKind
    readonly slot: RoleSlot | null
    readonly reasoning: Reasoning
    readonly show: boolean
    readonly busy: boolean
  },
) {
  if (!opts.show || opts.kind === 'setDecision') return null
  const kind = opts.kind
  const slot = opts.slot
  return Select(h, {
    key: `${opts.keyPrefix}-reasoning`,
    props: {
      items: REASONING_ITEMS,
      value: opts.reasoning,
      disabled: opts.busy || !slot,
      ariaLabel: `${opts.label} reasoning effort`,
      triggerClassName: 'h-9 w-full text-[13px] sm:w-[108px] md:h-8 md:text-xs',
    },
    onEmit: {
      Changed: ({ value: next }) =>
        next && isReasoning(next) && slot
          ? ModelsMessage.RunMutation({
              mutation: { kind, provider: slot.provider, model: slot.model, reasoning: next },
            })
          : undefined,
    },
  })
}

function renderRoleRow(
  h: Html.H<typeof ModelsMessage.Type>,
  opts: {
    readonly keyPrefix: string
    readonly labelId: string
    readonly label: string
    readonly subtitle: string
    readonly subtitleMono: boolean
    readonly icon: IconRenderer
    readonly primary?: boolean
    readonly placeholder: string
    readonly kind: RoleMutationKind
    readonly slot: RoleSlot | null
    readonly items: ReadonlyArray<PickerOption>
    readonly allowNone: boolean
    readonly supportsReasoning: boolean
    readonly defaultReasoning?: Reasoning
    readonly busy: boolean
  },
) {
  const reasoning: Reasoning = opts.slot?.reasoning ?? opts.defaultReasoning ?? 'off'
  const value = opts.slot
    ? `${opts.slot.provider}/${opts.slot.model}`
    : opts.allowNone
      ? NONE_MODEL
      : null
  const showReasoning = opts.supportsReasoning && (!opts.allowNone || opts.slot !== null)
  const triggerClass = cn(
    'h-9 text-[13px] md:h-8 md:text-xs',
    opts.slot ? 'font-mono' : 'text-muted-foreground',
  )

  return h.div.class(ROLE_ROW_CLASS).children(
    h.div
      .class('flex min-w-0 items-center gap-3')
      .children(
        renderRoleBadge(h, opts.icon, opts.primary === true),
        h.div
          .class('min-w-0')
          .children(
            h.p
              .attrs({ id: opts.labelId })
              .class('truncate text-[13px] font-medium text-foreground')
              .children(opts.label),
            h.p
              .class(
                cn(
                  'truncate text-xs text-muted-foreground',
                  opts.subtitleMono ? 'font-mono' : undefined,
                ),
              )
              .children(opts.subtitle),
          ),
      ),
    h.div.class('flex shrink-0 flex-col gap-2 sm:flex-row sm:items-center').children(
      Picker(h, {
        key: `${opts.keyPrefix}-picker`,
        props: {
          items: withCurrentOption(opts.items, value),
          value,
          placeholder: opts.placeholder,
          ariaLabelledby: opts.labelId,
          disabled: opts.busy || (!opts.allowNone && opts.items.length === 0),
          className: 'w-full sm:w-[200px]',
          triggerClassName: triggerClass,
        },
        onEmit: {
          Changed: ({ value: next }) =>
            buildRoleChangeMessage(opts.kind, opts.allowNone, reasoning, next),
        },
      }),
      renderRoleReasoningSelect(h, {
        keyPrefix: opts.keyPrefix,
        label: opts.label,
        kind: opts.kind,
        slot: opts.slot,
        reasoning,
        show: showReasoning,
        busy: opts.busy,
      }),
    ),
  )
}

export function renderRolesSection(
  h: Html.H<typeof ModelsMessage.Type>,
  models: ModelsPayload,
  busy: boolean,
) {
  const enabledModels: ReadonlyArray<PickerOption> = models.providers
    .filter(p => p.api !== 'decision')
    .flatMap(p =>
      p.models
        .filter(m => m.enabled)
        .map(m => ({
          value: `${p.id}/${m.id}`,
          label: m.name ?? m.id,
          hint: providerName(p),
          group: providerLabel(p),
        })),
    )
  const decisionModels: ReadonlyArray<PickerOption> = models.providers
    .filter(p => p.api === 'decision')
    .flatMap(p =>
      p.models
        .filter(m => m.enabled)
        .map(m => ({
          value: `${p.id}/${m.id}`,
          label: m.name ?? m.id,
          hint: providerName(p),
          group: providerLabel(p),
        })),
    )
  const compactionItems: ReadonlyArray<PickerOption> = [
    { value: NONE_MODEL, label: 'Same as main', hint: null, group: null },
    ...enabledModels,
  ]
  const utilityItems: ReadonlyArray<PickerOption> = [
    { value: NONE_MODEL, label: 'None', hint: null, group: null },
    ...enabledModels,
  ]
  const decisionItems: ReadonlyArray<PickerOption> = [
    {
      value: NONE_MODEL,
      label: models.utility ? 'Same as utility' : 'None',
      hint: null,
      group: null,
    },
    ...decisionModels,
  ]

  const showDecision = decisionModels.length > 0 || models.decision !== null

  return h.div
    .class(
      'divide-y divide-border rounded-[10px] border border-border bg-card shadow-[var(--shadow-card)]',
    )
    .children(
      renderRoleRow(h, {
        keyPrefix: 'role-main',
        labelId: 'role-main',
        label: 'Main',
        subtitle: ROLE_NOTES.main,
        subtitleMono: false,
        icon: SparklesIcon,
        primary: true,
        placeholder: 'Choose main model',
        kind: 'setMain',
        slot: models.main,
        items: enabledModels,
        allowNone: false,
        supportsReasoning: true,
        defaultReasoning: 'medium',
        busy,
      }),
      renderRoleRow(h, {
        keyPrefix: 'role-comp',
        labelId: 'role-compaction',
        label: 'Compaction',
        subtitle: ROLE_NOTES.compaction,
        subtitleMono: false,
        icon: ArchiveIcon,
        placeholder: 'Same as main',
        kind: 'setCompaction',
        slot: models.compaction,
        items: compactionItems,
        allowNone: true,
        supportsReasoning: true,
        defaultReasoning: 'medium',
        busy,
      }),
      renderRoleRow(h, {
        keyPrefix: 'role-util',
        labelId: 'role-utility',
        label: 'Utility',
        subtitle: ROLE_NOTES.utility,
        subtitleMono: false,
        icon: lineIcon('models'),
        placeholder: 'None',
        kind: 'setUtility',
        slot: models.utility,
        items: utilityItems,
        allowNone: true,
        supportsReasoning: true,
        defaultReasoning: 'off',
        busy,
      }),
      showDecision
        ? renderRoleRow(h, {
            keyPrefix: 'role-dec',
            labelId: 'role-decision',
            label: 'Decision',
            subtitle: models.decision
              ? models.decision.provider
              : models.utility
                ? 'Uses utility'
                : 'Off',
            subtitleMono: models.decision !== null,
            icon: SlidersHorizontalIcon,
            placeholder: models.utility ? 'Same as utility' : 'None',
            kind: 'setDecision',
            slot: models.decision,
            items: decisionItems,
            allowNone: true,
            supportsReasoning: false,
            busy,
          })
        : null,
    )
}
