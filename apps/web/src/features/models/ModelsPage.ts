import { Api } from '@blob-1/client/api'
import {
  type ModelInfo,
  ModelsPayload,
  ProviderApi,
  ProviderItem,
  Reasoning,
} from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Dialog } from 'effect/ui/kit'

import {
  ArchiveIcon,
  CpuIcon,
  PlusIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  XIcon,
  type IconRenderer,
} from '~/components/icons'
import {
  EmptyState,
  FieldError,
  FieldRow,
  Framed,
  Page,
  PageError,
  columnClassName,
  tableRowHoverClassName,
} from '~/components/layout/Page'
import { TableSkeleton } from '~/components/layout/Skeleton'
import { PanelNavigation, ToolbarSearch } from '~/components/layout/PanelToolbar'
import { Picker, type PickerOption } from '~/components/Picker'
import { ProviderIcon, providerLabel, providerName } from '~/components/ProviderIcon'
import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
import { Select } from '~/components/ui/Select'
import { Switch } from '~/components/ui/Switch'
import { TipButton } from '~/components/ui/TipButton'
import {
  buttonClass,
  dialogBackdropClass,
  dialogFooterClass,
  dialogHeaderClass,
  dialogPopupClass,
  dialogTitleClass,
  dialogViewportClass,
  inputClass,
} from '~/components/ui/styles'
import {
  InvalidateQueries,
  ModelsQuery,
  ProvidersQuery,
  queryErrorMessage,
  queryValue,
} from '~/lib/queries'
import { ChatGptSignIn } from '~/features/setup/ChatGptSignIn'
import { ROLE_NOTES } from '~/features/setup/SetupPage'
import { formatApiError, type DisplayableError } from '~/lib/runtime'
import { cn } from '~/lib/utils'

const ModelsTab = Schema.Literals(['providers', 'models', 'roles'])
type ModelsTab = typeof ModelsTab.Type

const API_LABELS = {
  responses: 'Responses',
  completions: 'Chat Completions',
  'opencode-go': 'OpenCode Go',
  decision: 'Decision',
} satisfies Record<ProviderApi, string>

const API_OPTIONS: ReadonlyArray<ProviderApi> = [
  'responses',
  'completions',
  'opencode-go',
  'decision',
]
const API_ITEMS = API_OPTIONS.map(value => ({ value, label: API_LABELS[value] }))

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
const PAGE_SIZE = 25
const NONE_MODEL = '\0none'

const providersGridClass = '@2xl:grid-cols-[minmax(0,0.8fr)_160px_minmax(0,1.1fr)_72px_58px_92px]'
const modelsGridClass = (showProvider: boolean) =>
  showProvider
    ? '@xl:grid-cols-[minmax(0,1fr)_104px_132px_56px_52px]'
    : '@xl:grid-cols-[minmax(0,1fr)_132px_56px_52px]'

function isProviderApi(v: string): v is ProviderApi {
  return v === 'responses' || v === 'completions' || v === 'opencode-go' || v === 'decision'
}

function isReasoning(v: string): v is Reasoning {
  return (
    v === 'off' || v === 'low' || v === 'medium' || v === 'high' || v === 'xhigh' || v === 'max'
  )
}

function splitModelKey(key: string) {
  const slash = key.indexOf('/')
  return { provider: key.slice(0, slash), model: key.slice(slash + 1) }
}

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

const ModelsMutation = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal('setMain'),
    provider: Schema.String,
    model: Schema.String,
    reasoning: Reasoning,
  }),
  Schema.Struct({
    kind: Schema.Literals(['setCompaction', 'setUtility']),
    provider: Schema.optional(Schema.String),
    model: Schema.optional(Schema.String),
    reasoning: Schema.optional(Reasoning),
  }),
  Schema.Struct({
    kind: Schema.Literal('setDecision'),
    provider: Schema.optional(Schema.String),
    model: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal('setEnabled'),
    provider: Schema.String,
    model: Schema.String,
    enabled: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal('setImages'),
    provider: Schema.String,
    model: Schema.String,
    images: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal('setLimit'),
    provider: Schema.String,
    model: Schema.String,
    limit: Schema.NullOr(Schema.Finite),
  }),
  Schema.Struct({ kind: Schema.Literal('setProviderApi'), id: Schema.String, api: ProviderApi }),
  Schema.Struct({ kind: Schema.Literal('refreshProvider'), id: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('removeProvider'), id: Schema.String }),
])

const ModelsMessage = UiSchema.TaggedEnum({
  RefreshRequested: {},
  SelectedTab: { tab: ModelsTab },
  UpdatedSearch: { value: Schema.String },
  SelectedProviderFilter: { provider: Schema.String },
  ClearedEnabledFilter: {},
  ChangedPage: { page: Schema.Int },
  RunMutation: { mutation: ModelsMutation },
  MutationDone: {},
  OpenedAddProvider: {},
  ClosedAddProvider: {},
  UpdatedProviderField: {
    field: Schema.Literals(['id', 'baseUrl', 'apiKey', 'modelsText']),
    value: Schema.String,
  },
  UpdatedProviderApi: { api: ProviderApi },
  SubmittedAddProvider: {},
  AddProviderSucceeded: {},
  AddProviderFailed: { error: Schema.String },
  OpenedKeyDialog: { provider: ProviderItem },
  ClosedKeyDialog: {},
  UpdatedKeyDraft: { value: Schema.String },
  SubmittedKey: {},
  KeySucceeded: {},
  KeyFailed: { error: Schema.String },
  UpdatedLimitDraft: { key: Schema.String, value: Schema.String },
  CommittedLimit: { provider: Schema.String, model: Schema.String, raw: Schema.String },
  SignedIn: {},
  OpenedPlan: { provider: Schema.String },
  ClosedPlan: {},
})

export class MutateModels extends Command.Service<MutateModels>()('models/Mutate', {
  args: { mutation: ModelsMutation },
  success: ModelsMessage,
  invalidates: () => [ModelsQuery, ProvidersQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ mutation }) => {
        const write = (() => {
          switch (mutation.kind) {
            case 'setMain':
              return api
                .request('models.setMain', {
                  provider: mutation.provider,
                  model: mutation.model,
                  reasoning: mutation.reasoning,
                })
                .pipe(Effect.asVoid)
            case 'setCompaction':
              return api
                .request('models.setCompaction', {
                  provider: mutation.provider,
                  model: mutation.model,
                  reasoning: mutation.reasoning,
                })
                .pipe(Effect.asVoid)
            case 'setUtility':
              return api
                .request('models.setUtility', {
                  provider: mutation.provider,
                  model: mutation.model,
                  reasoning: mutation.reasoning,
                })
                .pipe(Effect.asVoid)
            case 'setDecision':
              return api
                .request('models.setDecision', {
                  provider: mutation.provider,
                  model: mutation.model,
                })
                .pipe(Effect.asVoid)
            case 'setEnabled':
              return api
                .request('models.setEnabled', {
                  provider: mutation.provider,
                  model: mutation.model,
                  enabled: mutation.enabled,
                })
                .pipe(Effect.asVoid)
            case 'setImages':
              return api
                .request('models.setImages', {
                  provider: mutation.provider,
                  model: mutation.model,
                  images: mutation.images,
                })
                .pipe(Effect.asVoid)
            case 'setLimit':
              return api
                .request('models.setLimit', {
                  provider: mutation.provider,
                  model: mutation.model,
                  limit: mutation.limit,
                })
                .pipe(Effect.asVoid)
            case 'setProviderApi':
              return api
                .request('providers.setApi', { id: mutation.id, api: mutation.api })
                .pipe(Effect.asVoid)
            case 'refreshProvider':
              return api.request('providers.refresh', { id: mutation.id }).pipe(Effect.asVoid)
            case 'removeProvider':
              return api.request('providers.remove', { id: mutation.id }).pipe(Effect.asVoid)
          }
        })()
        return write.pipe(
          Effect.match({
            onSuccess: () => ModelsMessage.MutationDone(),
            onFailure: () => ModelsMessage.MutationDone(),
          }),
        )
      }
    }),
  )
}

export class AddProvider extends Command.Service<AddProvider>()('models/AddProvider', {
  args: {
    id: Schema.String,
    api: ProviderApi,
    baseUrl: Schema.String,
    apiKey: Schema.optional(Schema.String),
    models: Schema.optional(Schema.Array(Schema.String)),
  },
  success: ModelsMessage,
  invalidates: () => [ModelsQuery, ProvidersQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return draft =>
        Effect.gen(function* () {
          yield* api.request('providers.add', draft)
          if (!draft.models?.length && draft.api !== 'decision') {
            yield* api.request('providers.refresh', { id: draft.id }).pipe(Effect.ignore)
          }
          return ModelsMessage.AddProviderSucceeded()
        }).pipe(
          Effect.catch(err =>
            Effect.succeed(ModelsMessage.AddProviderFailed({ error: formatApiError(err) })),
          ),
        )
    }),
  )
}

export class UpdateProviderKey extends Command.Service<UpdateProviderKey>()(
  'models/UpdateProviderKey',
  {
    args: { id: Schema.String, apiKey: Schema.String },
    success: ModelsMessage,
    invalidates: () => [ModelsQuery, ProvidersQuery],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id, apiKey }) =>
        (apiKey === ''
          ? api.request('providers.clearKey', { id })
          : api.request('providers.setKey', { id, apiKey })
        ).pipe(
          Effect.match({
            onSuccess: () => ModelsMessage.KeySucceeded(),
            onFailure: err => ModelsMessage.KeyFailed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

interface AddProviderPayload {
  id: string
  api: ProviderApi
  baseUrl: string
  apiKey?: string
  models?: Array<string>
}

interface ProviderFormDraft {
  readonly id: string
  readonly api: ProviderApi
  readonly baseUrl: string
  readonly apiKey: string
  readonly modelsText: string
}

const EMPTY_PROVIDER_DRAFT: ProviderFormDraft = {
  id: '',
  api: 'responses',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  modelsText: '',
}

export const ModelsPage = Html.component({
  name: 'ModelsPage',
  props: Schema.Struct({
    initialTab: Schema.optional(ModelsTab),
    enabledFilter: Schema.optional(Schema.Boolean),
  }),
  model: Schema.Struct({
    selectedTab: Schema.NullOr(ModelsTab),
    search: Schema.String,
    providerFilter: Schema.String,
    enabledFilter: Schema.NullOr(Schema.Boolean),
    page: Schema.Int,
    busy: Schema.Boolean,
    refreshingProviderId: Schema.NullOr(Schema.String),
    addOpen: Schema.Boolean,
    /** The ChatGPT provider that signs in again. */
    planProvider: Schema.NullOr(Schema.String),
    addSaving: Schema.Boolean,
    addError: Schema.NullOr(Schema.String),
    providerDraft: Schema.Struct({
      id: Schema.String,
      api: ProviderApi,
      baseUrl: Schema.String,
      apiKey: Schema.String,
      modelsText: Schema.String,
    }),
    keyProvider: Schema.NullOr(ProviderItem),
    keyDraft: Schema.String,
    keySaving: Schema.Boolean,
    keyError: Schema.NullOr(Schema.String),
    limitDrafts: Schema.Record(Schema.String, Schema.String),
  }),
  message: ModelsMessage,
  queries: {
    models: {
      query: ModelsQuery,
      args: () => ({}),
    },
    providers: {
      query: ProvidersQuery,
      args: () => ({}),
    },
  },
}).make({
  init: $ => ({
    selectedTab: $.props.initialTab ?? null,
    search: '',
    providerFilter: '',
    enabledFilter: $.props.enabledFilter ?? null,
    page: 0,
    busy: false,
    refreshingProviderId: null,
    addOpen: false,
    planProvider: null,
    addSaving: false,
    addError: null,
    providerDraft: EMPTY_PROVIDER_DRAFT,
    keyProvider: null,
    keyDraft: '',
    keySaving: false,
    keyError: null,
    limitDrafts: {},
  }),
  onPropsChange: (next, prev) =>
    prev.initialTab !== next.initialTab && next.initialTab !== undefined
      ? ModelsMessage.SelectedTab({ tab: next.initialTab })
      : undefined,
  update: {
    RefreshRequested: $ =>
      $.run(InvalidateQueries.make({ keys: ['models', 'providers'] }).pipe(Command.asNoop)),
    SelectedTab: ($, { tab }) => $.evolve({ selectedTab: tab }),
    UpdatedSearch: ($, { value }) => $.evolve({ search: value, page: 0 }),
    SelectedProviderFilter: ($, { provider }) => $.evolve({ providerFilter: provider, page: 0 }),
    ClearedEnabledFilter: $ => $.evolve({ enabledFilter: null, page: 0 }),
    ChangedPage: ($, { page }) => $.evolve({ page }),
    RunMutation: ($, { mutation }) =>
      $.evolve({
        busy: true,
        refreshingProviderId: mutation.kind === 'refreshProvider' ? mutation.id : null,
      }).run(MutateModels.make({ mutation })),
    MutationDone: $ => $.evolve({ busy: false, refreshingProviderId: null }),
    OpenedAddProvider: $ =>
      $.evolve({
        addOpen: true,
        addSaving: false,
        addError: null,
        providerDraft: EMPTY_PROVIDER_DRAFT,
      }),
    ClosedAddProvider: $ => $.evolve({ addOpen: false, addError: null }),
    UpdatedProviderField: ($, { field, value }) =>
      $.evolve({ addError: null, providerDraft: d => ({ ...d, [field]: value }) }),
    UpdatedProviderApi: ($, { api }) =>
      $.evolve({ addError: null, providerDraft: d => ({ ...d, api }) }),
    SubmittedAddProvider: $ => {
      const d = $.model.providerDraft
      if (!d.id.trim() || !d.baseUrl.trim()) return $.model
      const models = d.modelsText
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
      const apiKey = d.apiKey.trim()
      const payload: AddProviderPayload = {
        id: d.id.trim(),
        api: d.api,
        baseUrl: d.baseUrl.trim(),
      }
      if (apiKey !== '') payload.apiKey = apiKey
      if (models.length > 0) payload.models = models
      return $.evolve({ addSaving: true, addError: null }).run(AddProvider.make(payload))
    },
    AddProviderSucceeded: $ =>
      $.evolve({
        addOpen: false,
        addSaving: false,
        addError: null,
        providerDraft: EMPTY_PROVIDER_DRAFT,
      }),
    AddProviderFailed: ($, { error }) => $.evolve({ addSaving: false, addError: error }),
    OpenedKeyDialog: ($, { provider }) =>
      $.evolve({ keyProvider: provider, keyDraft: '', keySaving: false, keyError: null }),
    ClosedKeyDialog: $ => $.evolve({ keyProvider: null, keyDraft: '', keyError: null }),
    UpdatedKeyDraft: ($, { value }) => $.evolve({ keyDraft: value, keyError: null }),
    SubmittedKey: $ => {
      if (!$.model.keyProvider) return $.model
      return $.evolve({ keySaving: true, keyError: null }).run(
        UpdateProviderKey.make({
          id: $.model.keyProvider.id,
          apiKey: $.model.keyDraft.trim(),
        }),
      )
    },
    KeySucceeded: $ =>
      $.evolve({
        keyProvider: null,
        keyDraft: '',
        keySaving: false,
        keyError: null,
      }),
    KeyFailed: ($, { error }) => $.evolve({ keySaving: false, keyError: error }),
    UpdatedLimitDraft: ($, { key, value }) =>
      $.evolve({ limitDrafts: prev => ({ ...prev, [key]: value }) }),
    CommittedLimit: ($, { provider, model, raw }) => {
      const parsed = parseContextLimit(raw)
      if (parsed === undefined) return $.model
      const key = `${provider}/${model}`
      const nextDrafts = { ...$.model.limitDrafts }
      delete nextDrafts[key]
      return $.evolve({ busy: true, limitDrafts: nextDrafts }).run(
        MutateModels.make({
          mutation: { kind: 'setLimit', provider, model, limit: parsed },
        }),
      )
    },
    SignedIn: $ => $.evolve({ addOpen: false, planProvider: null }),
    OpenedPlan: ($, { provider }) => $.evolve({ planProvider: provider }),
    ClosedPlan: $ => $.evolve({ planProvider: null }),
  },
  view: (h, model) => {
    const modelsResult = h.queries.models
    const providersResult = h.queries.providers
    const models = queryValue(modelsResult)
    const providersData = queryValue(providersResult)
    if (models === undefined || providersData === undefined) {
      const message = modelsPageError(modelsResult, providersResult)
      return Page(
        h,
        { title: 'Models', width: 'wide' },
        message !== null
          ? PageError(h, message, ModelsMessage.RefreshRequested())
          : TableSkeleton(h),
      )
    }

    const providers = providersData.providers
    const tab = model.selectedTab ?? 'models'
    const toolbar = renderModelsToolbar(h, {
      tab,
      providerIds: models.providers.map(p => ({ id: p.id, label: providerLabel(p) })),
      enabledFilter: model.enabledFilter,
      providerFilter: model.providerFilter,
      search: model.search,
    })

    const body = renderModelsBody(h, tab, models, providers, model)

    const content = h.div.class('contents').children(
      h.div
        .class(
          cn(
            'scrollbar-gutter-both min-h-0 flex-1 overflow-auto',
            tab === 'roles' ? 'px-5 py-5 md:px-8 md:py-6' : 'px-4 pt-2 pb-10 md:px-6',
          ),
        )
        .children(
          tab === 'roles'
            ? h.div.class(cn('mx-auto w-full', columnClassName.form)).children(body)
            : body,
        ),
      Dialog(h, {
        props: { open: model.addOpen },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => ModelsMessage.ClosedAddProvider(),
          Settled: () => undefined,
        },
        view: dialog =>
          dialog.portal(h.div)?.children(
            dialog.backdrop(h.div)?.class(dialogBackdropClass) ?? null,
            dialog
              .viewport(h.div)
              .class(dialogViewportClass)
              .children(
                dialog
                  .popup(h.div)
                  .class(`${dialogPopupClass} sm:max-w-md`)
                  .children(
                    h.div
                      .class(dialogHeaderClass)
                      .children(
                        dialog.title(h.h2).class(dialogTitleClass).children('Add provider'),
                      ),
                    h.div.class('mb-4 flex flex-col gap-2 border-b pb-4').children(
                      h.p.class('text-[13px] font-medium').children('ChatGPT subscription'),
                      ChatGptSignIn(h, {
                        key: 'add-chatgpt',
                        props: { label: 'Continue with ChatGPT' },
                        onEmit: { Connected: () => ModelsMessage.SignedIn() },
                      }),
                    ),
                    renderProviderForm(h, model.providerDraft, model.addSaving, model.addError),
                  ),
              ),
          ) ?? h.text(''),
      }),
      Dialog(h, {
        props: { open: model.planProvider !== null },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => ModelsMessage.ClosedPlan(),
          Settled: () => undefined,
        },
        view: dialog =>
          dialog.portal(h.div)?.children(
            dialog.backdrop(h.div)?.class(dialogBackdropClass) ?? null,
            dialog
              .viewport(h.div)
              .class(dialogViewportClass)
              .children(
                dialog
                  .popup(h.div)
                  .class(`${dialogPopupClass} sm:max-w-md`)
                  .children(
                    h.div
                      .class(dialogHeaderClass)
                      .children(dialog.title(h.h2).class(dialogTitleClass).children('ChatGPT')),
                    ChatGptSignIn(h, {
                      key: `plan-${model.planProvider}`,
                      props: {
                        label: 'Continue with ChatGPT',
                        provider: model.planProvider ?? undefined,
                      },
                      onEmit: { Connected: () => ModelsMessage.SignedIn() },
                    }),
                  ),
              ),
          ) ?? h.text(''),
      }),
      Dialog(h, {
        props: { open: model.keyProvider !== null },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => ModelsMessage.ClosedKeyDialog(),
          Settled: () => undefined,
        },
        view: dialog =>
          dialog.portal(h.div)?.children(
            dialog.backdrop(h.div)?.class(dialogBackdropClass) ?? null,
            dialog
              .viewport(h.div)
              .class(dialogViewportClass)
              .children(
                dialog
                  .popup(h.div)
                  .class(`${dialogPopupClass} sm:max-w-md`)
                  .children(
                    h.div.class(dialogHeaderClass).children(
                      dialog
                        .title(h.h2)
                        .class(dialogTitleClass)
                        .children(`API key · ${model.keyProvider?.id ?? ''}`),
                    ),
                    h.form
                      .class('space-y-1')
                      .on('submit', ModelsMessage.SubmittedKey())
                      .children(
                        FieldRow(
                          h,
                          { id: 'edit-prov-key', label: 'Key' },
                          h.input
                            .attrs({
                              id: 'edit-prov-key',
                              type: 'password',
                              placeholder: 'Leave blank to clear',
                            })
                            .value(model.keyDraft)
                            .disabled(model.keySaving)
                            .class(inputClass())
                            .on('input', ({ value }) => ModelsMessage.UpdatedKeyDraft({ value })),
                        ),
                        model.keyError ? FieldError(h, model.keyError) : null,
                        h.div.class(`${dialogFooterClass} mt-4`).children(
                          h.button
                            .attrs({ type: 'button' })
                            .disabled(model.keySaving)
                            .class(buttonClass({ variant: 'ghost' }))
                            .on('click', ModelsMessage.ClosedKeyDialog())
                            .children('Cancel'),
                          h.button
                            .attrs({ type: 'submit' })
                            .disabled(model.keySaving)
                            .class(buttonClass())
                            .children(model.keySaving ? 'Saving…' : 'Save'),
                        ),
                      ),
                  ),
              ),
          ) ?? h.text(''),
      }),
    )

    return Framed(h, toolbar, content)
  },
})

function renderModelsBody(
  h: Html.H<typeof ModelsMessage.Type>,
  tab: ModelsTab,
  models: ModelsPayload,
  providers: ReadonlyArray<ProviderItem>,
  model: {
    readonly refreshingProviderId: string | null
    readonly busy: boolean
    readonly search: string
    readonly providerFilter: string
    readonly enabledFilter: boolean | null
    readonly page: number
    readonly limitDrafts: Readonly<Record<string, string>>
  },
) {
  if (tab === 'providers') {
    return renderProvidersTable(h, providers, model.refreshingProviderId, model.busy)
  }
  if (tab === 'roles') {
    return renderRolesSection(h, models, model.busy)
  }
  return renderModelsCatalog(h, models, model)
}

function modelsPageError(
  modelsResult: AsyncResult.AsyncResult<unknown, DisplayableError>,
  providersResult: AsyncResult.AsyncResult<unknown, DisplayableError>,
): string | null {
  if (queryValue(modelsResult) === undefined && AsyncResult.isFailure(modelsResult)) {
    return queryErrorMessage(modelsResult, 'Failed to load models')
  }
  if (queryValue(providersResult) === undefined && AsyncResult.isFailure(providersResult)) {
    return queryErrorMessage(providersResult, 'Failed to load models')
  }
  return null
}

function renderModelsToolbar(
  h: Html.H<typeof ModelsMessage.Type>,
  opts: {
    readonly tab: ModelsTab
    readonly providerIds: ReadonlyArray<{ readonly id: string; readonly label: string }>
    readonly enabledFilter: boolean | null
    readonly providerFilter: string
    readonly search: string
  },
) {
  const { tab, providerIds } = opts
  return PanelNavigation(
    h,
    h.div.class('flex min-w-0 flex-1 items-center gap-2 md:gap-3').children(
      h.h1
        .class('hidden shrink-0 truncate text-[13px] font-medium text-foreground md:block')
        .children('Models'),
      h.div
        .attrs({ role: 'tablist', 'aria-label': 'Model settings' })
        .class(
          'inline-flex h-10 items-center gap-0.5 rounded-[10px] bg-secondary p-1 md:h-7 md:rounded-[8px] md:p-0.5',
        )
        .children(
          (['providers', 'models', 'roles'] as const).map(t => {
            const active = tab === t
            const label = t === 'providers' ? 'Providers' : t === 'models' ? 'Models' : 'Roles'
            return h.button
              .key(t)
              .attrs({ type: 'button', role: 'tab', 'aria-selected': active ? 'true' : 'false' })
              .class(
                cn(
                  'h-full rounded-[7px] px-3 text-[14px] font-medium transition-colors md:rounded-[6px] md:px-2.5 md:text-[12px]',
                  active
                    ? 'bg-card text-foreground shadow-[var(--shadow-card)]'
                    : 'text-muted-foreground hover:text-foreground',
                ),
              )
              .on('click', ModelsMessage.SelectedTab({ tab: t }))
              .children(label)
          }),
        ),
      tab === 'providers'
        ? h.button
            .attrs({ type: 'button' })
            .class(buttonClass({ size: 'sm', className: 'ml-auto' }))
            .on('click', ModelsMessage.OpenedAddProvider())
            .children(PlusIcon(h, { className: 'size-3.5' }), 'Add provider')
        : null,
      tab === 'models'
        ? h.div.class('ml-auto flex min-w-0 items-center gap-1.5').children(
            opts.enabledFilter !== null
              ? h.button
                  .attrs({ type: 'button' })
                  .class(buttonClass({ variant: 'secondary', size: 'sm' }))
                  .on('click', ModelsMessage.ClearedEnabledFilter())
                  .children(
                    opts.enabledFilter ? 'Enabled' : 'Disabled',
                    XIcon(h, { className: 'size-3.5' }),
                  )
              : null,
            providerIds.length > 1
              ? Select(h, {
                  key: 'provider-filter',
                  props: {
                    items: [
                      { value: '', label: 'All providers' },
                      ...providerIds.map(({ id, label }) => ({ value: id, label })),
                    ],
                    value: opts.providerFilter,
                    ariaLabel: 'Filter by provider',
                    size: 'sm',
                    triggerClassName: 'h-7 w-36 text-xs',
                  },
                  onEmit: {
                    Changed: ({ value }) =>
                      ModelsMessage.SelectedProviderFilter({ provider: value ?? '' }),
                  },
                })
              : null,
            ToolbarSearch(h, {
              key: 'models-search',
              props: {
                label: 'Filter models',
                value: opts.search,
                active: opts.providerFilter !== '',
              },
              onEmit: { Changed: ({ value }) => ModelsMessage.UpdatedSearch({ value }) },
            }),
          )
        : null,
    ),
  )
}

function renderProviderForm(
  h: Html.H<typeof ModelsMessage.Type>,
  draft: {
    readonly id: string
    readonly api: ProviderApi
    readonly baseUrl: string
    readonly apiKey: string
    readonly modelsText: string
  },
  saving: boolean,
  error: string | null,
) {
  return h.form
    .class('space-y-1')
    .on('submit', ModelsMessage.SubmittedAddProvider())
    .children(
      FieldRow(
        h,
        { id: 'prov-id', label: 'Provider ID' },
        h.input
          .attrs({ id: 'prov-id', placeholder: 'openai' })
          .value(draft.id)
          .disabled(saving)
          .class(inputClass('font-mono'))
          .on('input', ({ value }) => ModelsMessage.UpdatedProviderField({ field: 'id', value })),
      ),
      FieldRow(
        h,
        { labelId: 'prov-api-label', label: 'API' },
        Select(h, {
          key: 'prov-api',
          props: {
            items: API_ITEMS,
            value: draft.api,
            disabled: saving,
            ariaLabelledby: 'prov-api-label',
          },
          onEmit: {
            Changed: ({ value }) =>
              value && isProviderApi(value)
                ? ModelsMessage.UpdatedProviderApi({ api: value })
                : undefined,
          },
        }),
      ),
      FieldRow(
        h,
        { id: 'prov-url', label: 'Base URL' },
        h.input
          .attrs({ id: 'prov-url', placeholder: 'https://api.openai.com/v1' })
          .value(draft.baseUrl)
          .disabled(saving)
          .class(inputClass('font-mono'))
          .on('input', ({ value }) =>
            ModelsMessage.UpdatedProviderField({ field: 'baseUrl', value }),
          ),
      ),
      FieldRow(
        h,
        { id: 'prov-key', label: 'API key' },
        h.input
          .attrs({ id: 'prov-key', type: 'password', placeholder: 'Optional' })
          .value(draft.apiKey)
          .disabled(saving)
          .class(inputClass())
          .on('input', ({ value }) =>
            ModelsMessage.UpdatedProviderField({ field: 'apiKey', value }),
          ),
      ),
      FieldRow(
        h,
        { id: 'prov-models', label: 'Models' },
        h.input
          .attrs({ id: 'prov-models', placeholder: 'Optional comma-separated model IDs' })
          .value(draft.modelsText)
          .disabled(saving)
          .class(inputClass('font-mono'))
          .on('input', ({ value }) =>
            ModelsMessage.UpdatedProviderField({ field: 'modelsText', value }),
          ),
      ),
      error ? FieldError(h, error) : null,
      h.div.class('mt-5 flex justify-end gap-2').children(
        h.button
          .attrs({ type: 'button' })
          .disabled(saving)
          .class(buttonClass({ variant: 'ghost' }))
          .on('click', ModelsMessage.ClosedAddProvider())
          .children('Cancel'),
        h.button
          .attrs({ type: 'submit' })
          .disabled(saving || !draft.id.trim() || !draft.baseUrl.trim())
          .class(buttonClass())
          .children(saving ? 'Connecting…' : 'Connect provider'),
      ),
    )
}

function statusLabel(provider: ProviderItem): string {
  if (provider.account != null) return provider.apiKey === 'set' ? 'Signed in' : 'Signed out'
  return provider.apiKey === 'set' ? 'Key saved' : 'No key'
}

/** Whose account it is, or the address: only its host, with the whole of it on hover. */
function connectionCell(h: Html.H<typeof ModelsMessage.Type>, provider: ProviderItem) {
  if (provider.account != null)
    return h.span.class('truncate text-xs text-muted-foreground').children(provider.account)
  const host = URL.canParse(provider.baseUrl) ? new URL(provider.baseUrl).host : provider.baseUrl
  return h.span
    .class('group/tip relative min-w-0 text-xs text-muted-foreground')
    .children(
      h.span.class('block truncate').children(host),
      h.span
        .class(
          'pointer-events-none absolute bottom-full left-0 z-10 mb-1 hidden rounded-md bg-foreground px-2 py-1 whitespace-nowrap text-background group-hover/tip:block',
        )
        .children(provider.baseUrl),
    )
}

function renderProvidersTable(
  h: Html.H<typeof ModelsMessage.Type>,
  providers: ReadonlyArray<ProviderItem>,
  refreshingId: string | null,
  busy: boolean,
) {
  if (providers.length === 0) return EmptyState(h, { icon: CpuIcon, text: 'No providers yet' })
  return h.div.class('@container').children(
    h.div
      .class(
        cn(
          'hidden h-9 items-center gap-x-3 border-b border-border text-[12px] font-medium text-muted-foreground @2xl:grid',
          providersGridClass,
        ),
      )
      .children(
        h.span.children('Provider'),
        h.span.children('Type'),
        h.span.children('Connection'),
        h.span.children('Status'),
        h.span.class('text-right').children('Models'),
        h.span,
      ),
    h.ul.class('flex flex-col divide-y').children(
      providers.map(provider =>
        h.li
          .key(provider.id)
          .class(
            cn(
              '-mx-2 grid grid-cols-1 items-center gap-x-3 gap-y-2 rounded-[6px] px-2 py-2 @2xl:min-h-11 @2xl:py-1.5',
              providersGridClass,
              tableRowHoverClassName,
            ),
          )
          .children(
            h.span
              .class('flex min-w-0 items-center gap-2.5 text-sm font-medium text-foreground')
              .children(
                ProviderIcon(h, provider, 'size-4'),
                h.span.class('truncate').children(providerName(provider)),
              ),
            provider.account != null
              ? h.span.class('text-xs').children('Subscription')
              : Select(h, {
                  key: `prov-api-${provider.id}`,
                  props: {
                    items: API_ITEMS,
                    value: provider.api,
                    disabled: busy,
                    ariaLabel: `API for ${provider.id}`,
                    size: 'sm',
                    triggerClassName: 'h-7 w-full text-xs',
                  },
                  onEmit: {
                    Changed: ({ value }) =>
                      value && isProviderApi(value) && value !== provider.api
                        ? ModelsMessage.RunMutation({
                            mutation: { kind: 'setProviderApi', id: provider.id, api: value },
                          })
                        : undefined,
                  },
                }),
            connectionCell(h, provider),
            h.span
              .class('inline-flex items-center gap-1.5 text-xs')
              .children(
                h.span
                  .attrs({ 'aria-hidden': 'true' })
                  .class(
                    cn('size-1.5 rounded-full', provider.apiKey === 'set' ? 'bg-ok' : 'bg-ring'),
                  ),
                h.span.class('text-muted-foreground').children(statusLabel(provider)),
              ),
            h.span
              .class('text-xs text-muted-foreground tabular-nums @2xl:text-right')
              .children(
                String(provider.modelCount),
                h.span.class('@2xl:hidden').children(' models'),
              ),
            h.div.class('flex items-center justify-end gap-1').children(
              provider.api !== 'decision'
                ? TipButton(h, {
                    key: `prov-ref-${provider.id}`,
                    props: {
                      tip: 'Refresh models',
                      ariaLabel: `Refresh models for ${provider.id}`,
                      icon: 'refresh-cw',
                      variant: 'ghost',
                      size: 'icon-xs',
                      disabled: refreshingId === provider.id || busy,
                    },
                    onEmit: {
                      Clicked: () =>
                        ModelsMessage.RunMutation({
                          mutation: { kind: 'refreshProvider', id: provider.id },
                        }),
                    },
                  })
                : null,
              provider.account == null
                ? TipButton(h, {
                    key: `prov-key-${provider.id}`,
                    props: {
                      tip: 'API key',
                      ariaLabel: `Edit API key for ${provider.id}`,
                      icon: 'key-round',
                      variant: 'ghost',
                      size: 'icon-xs',
                      disabled: busy,
                    },
                    onEmit: { Clicked: () => ModelsMessage.OpenedKeyDialog({ provider }) },
                  })
                : provider.apiKey === 'set'
                  ? null
                  : h.button
                      .attrs({ type: 'button' })
                      .class(buttonClass({ variant: 'outline', size: 'xs' }))
                      .on('click', ModelsMessage.OpenedPlan({ provider: provider.id }))
                      .children('Sign In'),
              ConfirmDialog(h, {
                key: `prov-rm-${provider.id}`,
                props: {
                  title: `Remove ${providerName(provider)}?`,
                  detail:
                    provider.account != null
                      ? 'Blob-1 signs out and stops using this account.'
                      : 'Its stored API key and discovered models will be removed.',
                  confirmLabel: 'Remove',
                  triggerAriaLabel: `Remove ${provider.id}`,
                  triggerVariant: 'ghost',
                  triggerSize: 'icon-xs',
                  icon: 'trash-2',
                  tooltip: provider.account == null ? 'Remove provider' : 'Sign out and remove',
                  disabled: busy,
                  triggerClassName:
                    'text-muted-foreground hover:bg-destructive/10 hover:text-destructive',
                },
                onEmit: {
                  Confirmed: () =>
                    ModelsMessage.RunMutation({
                      mutation: { kind: 'removeProvider', id: provider.id },
                    }),
                },
              }),
            ),
          ),
      ),
    ),
  )
}

function renderModelsCatalog(
  h: Html.H<typeof ModelsMessage.Type>,
  models: ModelsPayload,
  state: {
    readonly search: string
    readonly providerFilter: string
    readonly enabledFilter: boolean | null
    readonly page: number
    readonly busy: boolean
    readonly limitDrafts: Record<string, string>
  },
) {
  const entries: Array<{
    readonly provider: string
    readonly api: ProviderApi
    readonly info: ModelInfo
  }> = models.providers
    .filter(p => p.api !== 'decision')
    .flatMap(p => p.models.map(info => ({ provider: p.id, api: p.api, info })))
  const needle = state.search.trim().toLowerCase()
  const filtered = entries.filter(entry => {
    if (state.providerFilter && entry.provider !== state.providerFilter) return false
    if (state.enabledFilter !== null && entry.info.enabled !== state.enabledFilter) return false
    if (
      needle &&
      !entry.info.id.toLowerCase().includes(needle) &&
      !entry.provider.toLowerCase().includes(needle)
    ) {
      return false
    }
    return true
  })

  if (entries.length === 0) return EmptyState(h, { icon: CpuIcon, text: 'No models yet' })
  if (filtered.length === 0) return EmptyState(h, { icon: SearchIcon, text: 'No models match' })

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const safePage = Math.min(state.page, totalPages - 1)
  const slice = filtered.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE)
  const showProvider = state.providerFilter === ''

  return h.div.class('@container flex flex-col gap-3').children(
    h.div
      .class(
        cn(
          'hidden h-9 items-center gap-x-3 border-b border-border text-[12px] font-medium text-muted-foreground @xl:grid',
          modelsGridClass(showProvider),
        ),
      )
      .children(
        h.span.children('Model'),
        showProvider ? h.span.children('Provider') : null,
        h.span.children('Context'),
        h.span.class('text-right').children('Images'),
        h.span.class('text-right').children('On'),
      ),
    h.ul.class('flex flex-col divide-y').children(
      slice.map(({ provider, info }) => {
        const key = `${provider}/${info.id}`
        const limitValue = state.limitDrafts[key] ?? (info.limit !== null ? String(info.limit) : '')
        return h.li
          .key(key)
          .class(
            cn(
              '-mx-2 grid grid-cols-1 items-center gap-x-3 gap-y-2 rounded-[6px] px-2 py-2 @xl:min-h-11 @xl:py-1.5',
              modelsGridClass(showProvider),
              tableRowHoverClassName,
            ),
          )
          .children(
            h.span
              .class('truncate font-mono text-sm font-medium text-foreground')
              .children(info.id),
            showProvider
              ? h.span.class('truncate font-mono text-xs text-muted-foreground').children(provider)
              : null,
            h.input
              .attrs({
                'aria-label': `Context limit for ${info.id}`,
                placeholder: info.context ? `${Math.round(info.context / 1000)}k` : 'auto',
              })
              .value(limitValue)
              .disabled(state.busy)
              .class(inputClass('h-7 font-mono text-xs'))
              .on('input', ({ value }) => ModelsMessage.UpdatedLimitDraft({ key, value }))
              .on('blur', () =>
                ModelsMessage.CommittedLimit({ provider, model: info.id, raw: limitValue }),
              ),
            h.div.class('flex items-center justify-between gap-2 @xl:justify-end').children(
              h.span.class('text-xs text-muted-foreground @xl:hidden').children('Images'),
              Switch(h, {
                key: `m-img-${key}`,
                props: {
                  checked: info.images,
                  disabled: state.busy,
                  ariaLabel: `Images for ${info.id}`,
                },
                onEmit: {
                  CheckedChanged: ({ checked }) =>
                    ModelsMessage.RunMutation({
                      mutation: { kind: 'setImages', provider, model: info.id, images: checked },
                    }),
                },
              }),
            ),
            h.div.class('flex items-center justify-between gap-2 @xl:justify-end').children(
              h.span.class('text-xs text-muted-foreground @xl:hidden').children('Enabled'),
              Switch(h, {
                key: `m-en-${key}`,
                props: {
                  checked: info.enabled,
                  disabled: state.busy,
                  ariaLabel: `Enable ${info.id}`,
                },
                onEmit: {
                  CheckedChanged: ({ checked }) =>
                    ModelsMessage.RunMutation({
                      mutation: { kind: 'setEnabled', provider, model: info.id, enabled: checked },
                    }),
                },
              }),
            ),
          )
      }),
    ),
    totalPages > 1
      ? h.div
          .class(
            'flex items-center justify-between border-t border-border pt-3 text-xs text-muted-foreground',
          )
          .children(
            h.span.children(
              `Showing ${safePage * PAGE_SIZE + 1}–${Math.min((safePage + 1) * PAGE_SIZE, filtered.length)} of ${filtered.length}`,
            ),
            h.div.class('flex items-center gap-1').children(
              h.button
                .attrs({ type: 'button' })
                .disabled(safePage === 0)
                .class(buttonClass({ variant: 'outline', size: 'xs' }))
                .on('click', ModelsMessage.ChangedPage({ page: safePage - 1 }))
                .children('Previous'),
              h.button
                .attrs({ type: 'button' })
                .disabled(safePage >= totalPages - 1)
                .class(buttonClass({ variant: 'outline', size: 'xs' }))
                .on('click', ModelsMessage.ChangedPage({ page: safePage + 1 }))
                .children('Next'),
            ),
          )
      : null,
  )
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

function renderRolesSection(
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
        icon: CpuIcon,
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
