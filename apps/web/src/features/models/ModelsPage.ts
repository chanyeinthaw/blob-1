import { ModelsPayload, ProviderApi, ProviderItem } from '@blob-1/contracts'
import { Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Dialog } from 'effect/ui/kit'
import {
  FieldError,
  FieldRow,
  Framed,
  Page,
  PageError,
  columnClassName,
} from '~/components/layout/Page'
import { TableSkeleton } from '~/components/layout/Skeleton'
import { providerLabel } from '~/components/ProviderIcon'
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
import { type DisplayableError } from '~/lib/runtime'
import { cn } from '~/lib/utils'
import {
  AddProvider,
  ModelsMessage,
  ModelsTab,
  MutateModels,
  UpdateProviderKey,
} from './modelsMessages'
import { renderProviderForm, renderProvidersTable } from './providersTab'
import { renderModelsCatalog, renderModelsToolbar } from './modelsTab'
import { renderRolesSection } from './rolesTab'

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
            'min-h-0 md:scrollbar-gutter-both flex-1 overflow-auto',
            tab === 'roles' ? 'px-4 py-2 md:px-8 md:py-6' : 'px-4 pt-2 pb-10 md:px-6',
          ),
        )
        .children(
          tab === 'roles'
            ? h.div.class(cn('mx-auto w-full', columnClassName.form)).children(body)
            : body,
        ),
      Dialog(h, {
        key: 'add',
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
        key: 'plan',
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
        key: 'key',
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
