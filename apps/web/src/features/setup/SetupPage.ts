import { Api } from '@blob-1/client/api'
import {
  type ModelsPayload,
  ProviderApi,
  type RequestPayload,
  type Slot,
  requests,
} from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { BlobTile } from '~/components/BlobMark'
import { FieldError, focusRingClassName } from '~/components/layout/Page'
import { Picker, type PickerOption } from '~/components/Picker'
import { providerLabel, providerName } from '~/components/ProviderIcon'
import { Select } from '~/components/ui/Select'
import { buttonClass, inputClass } from '~/components/ui/styles'
import { ChatGptSignIn } from '~/features/setup/ChatGptSignIn'
import { ModelsQuery, ProvidersQuery, queryValue } from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'

/** What each job is, here and in the settings. */
export const ROLE_NOTES = {
  main: 'Talks to you and does the work.',
  utility: 'Quick jobs, such as summaries. A small, cheap model is best.',
  compaction: 'Shortens long tasks so they can go on.',
} as const

const NONE = '__none__'

const PRESETS = [
  { id: 'openai', label: 'OpenAI', api: 'responses', baseUrl: 'https://api.openai.com/v1' },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    api: 'completions',
    baseUrl: 'https://openrouter.ai/api/v1',
  },
  {
    id: 'opencode-go',
    label: 'OpenCode Go',
    api: 'opencode-go',
    baseUrl: 'https://opencode.ai/inference/go/v1',
  },
  { id: 'custom', label: 'Other', api: 'completions', baseUrl: '' },
] as const

const RoleChange = Schema.Union([
  Schema.Struct({ role: Schema.Literal('main'), slot: requests['models.setMain'].request }),
  Schema.Struct({ role: Schema.Literal('utility'), slot: requests['models.setUtility'].request }),
  Schema.Struct({
    role: Schema.Literal('compaction'),
    slot: requests['models.setCompaction'].request,
  }),
])

const SetupMessage = UiSchema.TaggedEnum({
  Chose: { byKey: Schema.Boolean },
  PickedPreset: { id: Schema.String },
  TypedUrl: { value: Schema.String },
  PickedApi: { api: ProviderApi },
  TypedKey: { value: Schema.String },
  Submitted: {},
  Connected: {},
  ChangedRole: { change: RoleChange },
  Settled: { error: Schema.NullOr(Schema.String) },
  WentBack: {},
  Started: {},
})

export const SetupEvents = UiSchema.TaggedEnum({ Finished: {} })

export class ConnectProvider extends Command.Service<ConnectProvider>()('setup/ConnectProvider', {
  args: { provider: requests['providers.add'].request },
  success: SetupMessage,
  invalidates: () => [ModelsQuery, ProvidersQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ provider }) =>
        api.request('providers.add', provider).pipe(
          // Reading its models also shows whether the key works.
          Effect.andThen(api.request('providers.refresh', { id: provider.id })),
          Effect.match({
            onSuccess: () => SetupMessage.Connected(),
            onFailure: err => SetupMessage.Settled({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class ChangeRole extends Command.Service<ChangeRole>()('setup/ChangeRole', {
  args: { change: RoleChange },
  success: SetupMessage,
  invalidates: () => [ModelsQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ change }) =>
        (change.role === 'main'
          ? api.request('models.setMain', change.slot)
          : change.role === 'utility'
            ? api.request('models.setUtility', change.slot)
            : api.request('models.setCompaction', change.slot)
        ).pipe(
          Effect.match({
            onSuccess: () => SetupMessage.Settled({ error: null }),
            onFailure: err => SetupMessage.Settled({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

type H = Html.H<typeof SetupMessage.Type>

function choice(
  h: H,
  options: {
    readonly active: boolean
    readonly byKey: boolean
    readonly title: string
    readonly note: string
  },
) {
  return h.button
    .attrs({ type: 'button', role: 'radio', 'aria-checked': options.active ? 'true' : 'false' })
    .class(cn('block w-full rounded-[8px] text-left', focusRingClassName))
    .on('click', SetupMessage.Chose({ byKey: options.byKey }))
    .children(
      h.span.class('block text-[13px] font-medium').children(options.title),
      h.span.class('mt-0.5 block text-xs text-muted-foreground').children(options.note),
    )
}

const cardClass = (active: boolean) =>
  cn(
    'flex flex-col gap-3 rounded-[10px] border p-3.5',
    active ? 'border-primary bg-primary/6' : 'border-border bg-card',
  )

interface KeyForm {
  readonly preset: string
  readonly baseUrl: string
  readonly api: ProviderApi
  readonly key: string
  readonly busy: boolean
}

function providerOf(form: KeyForm): RequestPayload<'providers.add'> | null {
  const preset = PRESETS.find(entry => entry.id === form.preset)
  if (preset === undefined) return null
  const custom = preset.id === 'custom'
  const baseUrl = custom ? form.baseUrl.trim() : preset.baseUrl
  const apiKey = form.key.trim()
  if (custom ? !baseUrl.includes('://') : apiKey === '') return null
  const provider = { id: preset.id, api: custom ? form.api : preset.api, baseUrl }
  return apiKey === '' ? provider : { ...provider, apiKey }
}

function keyForm(h: H, form: KeyForm) {
  const custom = form.preset === 'custom'
  return h.form
    .class('flex flex-col items-start gap-2')
    .on('submit', SetupMessage.Submitted())
    .children(
      Select(h, {
        key: 'preset',
        props: {
          items: PRESETS.map(({ id, label }) => ({ value: id, label })),
          value: form.preset,
          disabled: form.busy,
          ariaLabel: 'Provider',
          size: 'sm',
          triggerClassName: 'w-full',
        },
        onEmit: {
          Changed: ({ value }) => (value ? SetupMessage.PickedPreset({ id: value }) : undefined),
        },
      }),
      custom
        ? h.input
            .attrs({ 'aria-label': 'Base URL', placeholder: 'https://example.com/v1' })
            .value(form.baseUrl)
            .disabled(form.busy)
            .class(cn(inputClass('font-mono'), 'w-full'))
            .on('input', ({ value }) => SetupMessage.TypedUrl({ value }))
        : null,
      custom
        ? Select(h, {
            key: 'api',
            props: {
              items: [
                { value: 'completions', label: 'Chat Completions' },
                { value: 'responses', label: 'Responses' },
              ],
              value: form.api,
              disabled: form.busy,
              ariaLabel: 'API',
              size: 'sm',
              triggerClassName: 'w-full',
            },
            onEmit: {
              Changed: ({ value }) =>
                SetupMessage.PickedApi({
                  api: value === 'responses' ? 'responses' : 'completions',
                }),
            },
          })
        : null,
      h.input
        .attrs({
          type: 'password',
          autocomplete: 'off',
          'aria-label': 'API key',
          placeholder: custom ? 'API key, if it needs one' : 'API key',
        })
        .value(form.key)
        .disabled(form.busy)
        .class(cn(inputClass(), 'w-full'))
        .on('input', ({ value }) => SetupMessage.TypedKey({ value })),
      h.button
        .attrs({ type: 'submit' })
        .disabled(form.busy || providerOf(form) === null)
        .class(buttonClass({ size: 'sm' }))
        .children(form.busy ? 'Connecting…' : 'Connect'),
    )
}

function modelOptions(models: ModelsPayload): ReadonlyArray<PickerOption> {
  return models.providers
    .filter(provider => provider.api !== 'decision')
    .flatMap(provider =>
      provider.models.map(model => ({
        value: `${provider.id}/${model.id}`,
        label: model.name ?? model.id,
        hint: providerName(provider),
        group: providerLabel(provider),
      })),
    )
}

function roleRow(
  h: H,
  options: {
    readonly role: 'main' | 'utility' | 'compaction'
    readonly label: string
    readonly slot: Slot | null
    readonly items: ReadonlyArray<PickerOption>
    readonly none: string | null
    readonly disabled: boolean
  },
) {
  const { role, slot, none } = options
  const items = none === null ? options.items : [{ value: NONE, label: none }, ...options.items]
  return h.div.class('flex items-start justify-between gap-4 px-4 py-3').children(
    h.div
      .class('min-w-0')
      .children(
        h.p.class('text-[13px] font-medium').children(options.label),
        h.p.class('mt-0.5 text-xs text-muted-foreground').children(ROLE_NOTES[role]),
      ),
    h.div.class('w-[210px] shrink-0').children(
      Picker(h, {
        key: role,
        props: {
          items,
          value: slot === null ? (none === null ? null : NONE) : `${slot.provider}/${slot.model}`,
          placeholder: 'Choose a model',
          ariaLabel: options.label,
          disabled: options.disabled,
        },
        onEmit: {
          Changed: ({ value }) => {
            if (value === null) return undefined
            const cut = value.indexOf('/')
            const picked = { provider: value.slice(0, cut), model: value.slice(cut + 1) }
            if (role === 'main')
              return SetupMessage.ChangedRole({
                change: { role, slot: { ...picked, reasoning: 'medium' } },
              })
            if (value === NONE) return SetupMessage.ChangedRole({ change: { role, slot: {} } })
            const reasoning = role === 'utility' ? 'low' : 'medium'
            return SetupMessage.ChangedRole({ change: { role, slot: { ...picked, reasoning } } })
          },
        },
      }),
    ),
  )
}

type ErrorLine = ReturnType<typeof FieldError<typeof SetupMessage.Type>> | null

function connectChoices(h: H, model: KeyForm & { readonly byKey: boolean }, error: ErrorLine) {
  return h.div
    .attrs({ role: 'radiogroup', 'aria-label': 'Connect a model' })
    .class('flex flex-col gap-2')
    .children(
      h.div.class(cardClass(!model.byKey)).children(
        choice(h, {
          active: !model.byKey,
          byKey: false,
          title: 'ChatGPT',
          note: 'Uses your Plus or Pro plan.',
        }),
        model.byKey
          ? null
          : ChatGptSignIn(h, {
              key: 'chatgpt',
              props: { label: 'Continue with ChatGPT' },
              onEmit: { Connected: () => SetupMessage.Connected() },
            }),
      ),
      h.div.class(cardClass(model.byKey)).children(
        choice(h, {
          active: model.byKey,
          byKey: true,
          title: 'API key',
          note: 'From OpenAI, OpenRouter, OpenCode Go or any compatible provider.',
        }),
        model.byKey ? keyForm(h, model) : null,
        model.byKey ? error : null,
      ),
    )
}

function roleList(h: H, models: ModelsPayload | undefined, disabled: boolean, error: ErrorLine) {
  const items = models === undefined ? [] : modelOptions(models)
  const row = { items, disabled }
  return h.div.class('flex flex-col gap-3').children(
    h.div
      .class(
        'divide-y divide-border rounded-[10px] border border-border bg-card shadow-[var(--shadow-card)]',
      )
      .children(
        roleRow(h, {
          ...row,
          role: 'main',
          label: 'Main',
          slot: models?.main ?? null,
          none: null,
        }),
        roleRow(h, {
          ...row,
          role: 'utility',
          label: 'Utility',
          slot: models?.utility ?? null,
          none: 'None',
        }),
        roleRow(h, {
          ...row,
          role: 'compaction',
          label: 'Compaction',
          slot: models?.compaction ?? null,
          none: 'Same as main',
        }),
      ),
    error,
    h.div.class('flex justify-center gap-2').children(
      h.button
        .attrs({ type: 'button' })
        .class(buttonClass({ variant: 'outline', size: 'sm' }))
        .on('click', SetupMessage.WentBack())
        .children('Back'),
      h.button
        .attrs({ type: 'button' })
        .disabled(models === undefined || models.main === null)
        .class(buttonClass({ size: 'sm' }))
        .on('click', SetupMessage.Started())
        .children('Start'),
    ),
  )
}

/** Stands in front of the app until there is a provider and a main model. Phones are sent to a computer. */
export const SetupPage = Html.component({
  name: 'SetupPage',
  model: Schema.Struct({
    /** Whether the provider is there and its models are being chosen. */
    choosing: Schema.Boolean,
    byKey: Schema.Boolean,
    preset: Schema.String,
    baseUrl: Schema.String,
    api: ProviderApi,
    key: Schema.String,
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: SetupMessage,
  events: SetupEvents,
  queries: { models: { query: ModelsQuery, args: () => ({}) } },
}).make({
  init: () => ({
    choosing: false,
    byKey: false,
    preset: 'openai',
    baseUrl: '',
    api: 'completions' as const,
    key: '',
    busy: false,
    error: null,
  }),
  update: {
    Chose: ($, { byKey }) => $.evolve({ byKey, error: null }),
    PickedPreset: ($, { id }) => $.evolve({ preset: id, error: null }),
    TypedUrl: ($, { value }) => $.evolve({ baseUrl: value, error: null }),
    PickedApi: ($, { api }) => $.evolve({ api }),
    TypedKey: ($, { value }) => $.evolve({ key: value, error: null }),
    Submitted: $ => {
      const provider = providerOf($.model)
      if (provider === null || $.model.busy) return $.model
      return $.evolve({ busy: true, error: null }).run(ConnectProvider.make({ provider }))
    },
    Connected: $ => $.evolve({ choosing: true, busy: false, key: '', error: null }),
    ChangedRole: ($, { change }) =>
      $.evolve({ busy: true, error: null }).run(ChangeRole.make({ change })),
    Settled: ($, { error }) => $.evolve({ busy: false, error }),
    WentBack: $ => $.evolve({ choosing: false, error: null }),
    Started: $ => $.emit(SetupEvents.Finished()),
  },
  view: (h, model) => {
    const error = model.error === null ? null : FieldError(h, model.error)
    return h.div
      .class('flex min-h-0 flex-1 overflow-auto bg-shelf p-6')
      .children(
        h.div
          .class('m-auto flex flex-col gap-3 text-center md:hidden')
          .children(
            BlobTile(h, 'mx-auto size-10 rounded-[10px]'),
            h.h1.class('text-[19px] font-semibold').children('Finish setup on a computer'),
            h.p
              .class('max-w-xs text-[15px] text-muted-foreground')
              .children('Blob-1 needs a model first. Open it on a Mac or in a browser there.'),
          ),
        h.div
          .class('m-auto hidden w-full max-w-[500px] flex-col gap-4 md:flex')
          .children(
            BlobTile(h, 'mx-auto size-10 rounded-[10px]'),
            h.div
              .class('text-center')
              .children(
                h.h1
                  .class('text-[19px] font-semibold')
                  .children(model.choosing ? 'Choose your models' : 'Connect a model'),
                h.p
                  .class('text-[13px] text-muted-foreground')
                  .children(
                    model.choosing
                      ? 'You can change this in Settings.'
                      : 'Blob-1 needs one to think.',
                  ),
              ),
            model.choosing
              ? roleList(h, queryValue(h.queries.models), model.busy, error)
              : connectChoices(h, model, error),
          ),
      )
  },
})
