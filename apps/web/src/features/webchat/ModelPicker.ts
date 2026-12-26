import { Api } from '@blob-1/client/api'
import { Reasoning, type ModelsPayload } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { KeyValueStore } from 'effect/persistence'
import { Command, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { CheckIcon, ChevronDownIcon, SearchIcon } from '~/components/icons'
import { focusRingClassName } from '~/components/layout/Page'
import { ProviderIcon, providerLabel, providerName } from '~/components/ProviderIcon'
import { ModelsQuery, queryValue } from '~/lib/queries'
import { cn } from '~/lib/utils'
import { AppRoute } from '~/routes'

import { ThinkingIndicator } from './ChatParts'

const FAVORITES = 'favorites'
const STORE_KEY = 'blob1:model-favorites'
const EFFORTS: ReadonlyArray<readonly [Reasoning, string]> = [
  ['off', 'Off'],
  ['low', 'Low'],
  ['medium', 'Medium'],
  ['high', 'High'],
  ['xhigh', 'Extra high'],
  ['max', 'Max'],
]

const effortName = (level: string) => EFFORTS.find(([id]) => id === level)?.[1] ?? level

const Stored = Schema.fromJsonString(Schema.Array(Schema.String))
const decodeStored = Schema.decodeUnknownSync(Stored)
const encodeStored = Schema.encodeSync(Stored)

const PickerMessage = UiSchema.TaggedEnum({
  Toggled: {},
  Closed: {},
  Loaded: { favorites: Schema.Array(Schema.String) },
  Saved: {},
  Filtered: { provider: Schema.String },
  Searched: { query: Schema.String },
  Starred: { key: Schema.String },
  Picked: { provider: Schema.String, model: Schema.String, reasoning: Reasoning },
  Settled: {},
})

export class LoadFavorites extends Command.Service<LoadFavorites>()('webchat/LoadFavorites', {
  args: {},
  success: PickerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const kvs = yield* KeyValueStore.KeyValueStore
      return () =>
        kvs.get(STORE_KEY).pipe(
          Effect.map(found =>
            PickerMessage.Loaded({ favorites: found === undefined ? [] : decodeStored(found) }),
          ),
          Effect.catchCause(() => Effect.succeed(PickerMessage.Loaded({ favorites: [] }))),
        )
    }),
  )
}

export class SaveFavorites extends Command.Service<SaveFavorites>()('webchat/SaveFavorites', {
  args: { favorites: Schema.Array(Schema.String) },
  success: PickerMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const kvs = yield* KeyValueStore.KeyValueStore
      return ({ favorites }) =>
        kvs
          .set(STORE_KEY, encodeStored(favorites))
          .pipe(Effect.ignore, Effect.as(PickerMessage.Saved()))
    }),
  )
}

export class SetMainModel extends Command.Service<SetMainModel>()('webchat/SetMainModel', {
  args: { provider: Schema.String, model: Schema.String, reasoning: Reasoning },
  success: PickerMessage,
  invalidates: () => [ModelsQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return choice =>
        api.request('models.setMain', choice).pipe(
          Effect.match({
            onSuccess: () => PickerMessage.Settled(),
            onFailure: () => PickerMessage.Settled(),
          }),
        )
    }),
  )
}

interface PickerState {
  readonly open: boolean
  readonly provider: string
  readonly query: string
  readonly favorites: ReadonlyArray<string>
}

/**
 * The model and effort the chat uses, chosen from one popover: providers, models, efforts. A phone
 * shows it as a pill that also says what Blob-1 is doing, and chooses in a sheet.
 */
export const ModelPicker = Html.component({
  name: 'ModelPicker',
  props: Schema.Struct({
    phone: Schema.optional(Schema.Boolean),
    typing: Schema.optional(Schema.Boolean),
    tasks: Schema.optional(Schema.Int),
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    provider: Schema.String,
    query: Schema.String,
    favorites: Schema.Array(Schema.String),
  }),
  message: PickerMessage,
  queries: { models: { query: ModelsQuery, args: () => ({}) } },
}).make({
  init: () => ({ open: false, provider: '', query: '', favorites: [] }),
  update: {
    Toggled: $ =>
      $.model.open
        ? $.evolve({ open: false })
        : $.evolve({
            open: true,
            // The sheet starts where the model in use is.
            provider: $.props.phone ? (queryValue($.queries.models)?.main?.provider ?? '') : '',
            query: '',
          }).run(LoadFavorites.make({})),
    Closed: $ => $.evolve({ open: false }),
    Loaded: ($, { favorites }) => $.evolve({ favorites }),
    Saved: $ => $.model,
    Filtered: ($, { provider }) =>
      $.evolve({ provider: current => (current === provider ? '' : provider) }),
    Searched: ($, { query }) => $.evolve({ query }),
    Starred: ($, { key }) => {
      const favorites = $.model.favorites.includes(key)
        ? $.model.favorites.filter(item => item !== key)
        : [...$.model.favorites, key]
      return $.evolve({ favorites }).run(SaveFavorites.make({ favorites }))
    },
    Picked: ($, choice) =>
      $.run(
        SetMainModel.make({
          provider: choice.provider,
          model: choice.model,
          reasoning: choice.reasoning,
        }),
      ),
    Settled: $ => $.model,
  },
  view: (h, model) => {
    const data = queryValue(h.queries.models)
    const main = data?.main
    if (data === undefined || !main) return h.div
    if (h.props.phone) return phonePicker(h, data, main, model, h.props)
    return h.div.class('relative').children(
      h.button
        .attrs({ type: 'button', 'aria-expanded': model.open ? 'true' : 'false' })
        .class(
          cn(
            'flex h-7 max-w-full items-center gap-1.5 rounded-lg px-2 hover:bg-accent',
            model.open && 'bg-accent',
            focusRingClassName,
          ),
        )
        .on('click', PickerMessage.Toggled())
        .children(
          ProviderIcon(
            h,
            data.providers.find(provider => provider.id === main.provider),
            'size-[15px]',
          ),
          h.span
            .class('truncate text-[13px] font-medium text-foreground')
            .children(modelName(data, main)),
          h.span.class('text-xs text-muted-foreground').children(effortName(main.reasoning)),
          ChevronDownIcon(h, { className: 'size-3 shrink-0 text-muted-foreground' }),
        ),
      model.open ? popover(h, data, model) : null,
    )
  },
})

type H = Html.H<typeof PickerMessage.Type>

/** What to call the model in use: the provider's name for it, or its id. */
function modelName(
  data: ModelsPayload,
  slot: { readonly provider: string; readonly model: string },
) {
  const provider = data.providers.find(item => item.id === slot.provider)
  return provider?.models.find(item => item.id === slot.model)?.name ?? slot.model
}

const chatProviders = (data: ModelsPayload) =>
  data.providers.filter(provider => provider.api !== 'decision')

function visibleModels(data: ModelsPayload, model: PickerState) {
  const needle = model.query.trim().toLowerCase()
  return chatProviders(data)
    .flatMap(provider =>
      provider.models
        .filter(item => item.enabled)
        .map(item => ({
          provider: provider.id,
          providerLabel: providerLabel(provider),
          model: item.id,
          name: item.name ?? item.id,
          key: `${provider.id}/${item.id}`,
        })),
    )
    .filter(
      row =>
        (model.provider === '' ||
          (model.provider === FAVORITES
            ? model.favorites.includes(row.key)
            : row.provider === model.provider)) &&
        (needle === '' || `${row.key} ${row.name}`.toLowerCase().includes(needle)),
    )
}

function popover(h: H, data: ModelsPayload, model: PickerState) {
  const main = data.main
  const providers = chatProviders(data)
  const shown = visibleModels(data, model)
  const filter = (
    id: string,
    label: string,
    face: string | View.Content<typeof PickerMessage.Type>,
  ) =>
    h.button
      .key(id)
      .attrs({ type: 'button', 'aria-label': label })
      .class(
        cn(
          'group/tip relative grid size-[34px] shrink-0 place-items-center rounded-md hover:bg-muted',
          model.provider === id && 'bg-muted',
          focusRingClassName,
        ),
      )
      .on('click', PickerMessage.Filtered({ provider: id }))
      .children(
        h.span.class('text-[15px] font-semibold text-primary').children(face),
        h.span
          .class(
            'pointer-events-none absolute top-1/2 right-full z-10 mr-1.5 hidden -translate-y-1/2 rounded-md bg-foreground px-2 py-1 text-xs whitespace-nowrap text-background group-hover/tip:block',
          )
          .children(label),
      )

  return h.div.children(
    h.button
      .attrs({ type: 'button', 'aria-label': 'Close', tabindex: '-1' })
      .class('fixed inset-0 z-40 cursor-default')
      .on('click', PickerMessage.Closed()),
    h.div
      .class(
        'absolute top-full right-0 z-50 mt-1 flex h-[300px] w-[min(440px,92vw)] rounded-xl border border-border bg-card shadow-[var(--shadow-popover)]',
      )
      .on('keydown', ({ key }) => (key === 'Escape' ? PickerMessage.Closed() : undefined))
      .children(
        h.div
          .class('flex w-11 shrink-0 flex-col items-center gap-1 border-r border-border py-1.5')
          .children(
            filter(FAVORITES, 'Favorites', '★'),
            h.span.class('h-px w-full bg-border'),
            ...providers.map(provider =>
              filter(provider.id, providerLabel(provider), ProviderIcon(h, provider)),
            ),
          ),
        h.div.class('flex min-w-0 flex-1 flex-col gap-1 p-1.5').children(
          h.input
            .attrs({ type: 'search', placeholder: 'Search models…', 'aria-label': 'Search models' })
            .value(model.query)
            .class(
              'h-8 shrink-0 rounded-lg border border-input bg-card px-2.5 text-[13px] outline-none focus:border-ring',
            )
            .on('input', ({ value }) => PickerMessage.Searched({ query: value })),
          h.div.class('min-h-0 flex-1 overflow-y-auto').children(
            shown.length === 0
              ? h.p
                  .class('px-2 py-2 text-xs text-muted-foreground')
                  .children(
                    model.provider === FAVORITES ? 'No favorites yet.' : 'No models switched on.',
                  )
              : shown.map(row => {
                  const current = main?.provider === row.provider && main.model === row.model
                  const starred = model.favorites.includes(row.key)
                  return h.div
                    .key(row.key)
                    .class(cn('flex items-center rounded-lg hover:bg-muted', current && 'bg-muted'))
                    .children(
                      h.button
                        .attrs({ type: 'button' })
                        .class('flex min-w-0 flex-1 items-center gap-2 px-2 py-1 text-left')
                        .on(
                          'click',
                          PickerMessage.Picked({
                            provider: row.provider,
                            model: row.model,
                            reasoning: main?.reasoning ?? 'medium',
                          }),
                        )
                        .children(
                          h.span
                            .class('min-w-0 flex-1')
                            .children(
                              h.span.class('block truncate text-[13px]').children(row.name),
                              h.span
                                .class('block truncate text-[11px] text-muted-foreground')
                                .children(row.providerLabel),
                            ),
                          current ? CheckIcon(h, { className: 'size-3.5 shrink-0' }) : null,
                        ),
                      h.button
                        .attrs({
                          type: 'button',
                          'aria-label': starred ? 'Remove favorite' : 'Add favorite',
                          'aria-pressed': starred ? 'true' : 'false',
                        })
                        .class(
                          cn(
                            'grid size-8 shrink-0 place-items-center text-sm',
                            starred ? 'text-amber-600' : 'text-muted-foreground/60',
                          ),
                        )
                        .on('click', PickerMessage.Starred({ key: row.key }))
                        .children(starred ? '★' : '☆'),
                    )
                }),
          ),
        ),
        h.div
          .class('flex w-[130px] shrink-0 flex-col gap-0.5 border-l border-border p-1.5')
          .children(
            h.p.class('px-2 py-1 text-[11px] font-medium text-muted-foreground').children('Effort'),
            ...EFFORTS.map(([level, label]) =>
              h.button
                .key(level)
                .attrs({ type: 'button' })
                .class(
                  cn(
                    'flex items-center justify-between rounded-md px-2 py-1 text-left text-[13px] hover:bg-muted',
                    main?.reasoning === level && 'font-semibold',
                  ),
                )
                .on(
                  'click',
                  PickerMessage.Picked({
                    provider: main?.provider ?? '',
                    model: main?.model ?? '',
                    reasoning: level,
                  }),
                )
                .children(
                  label,
                  main?.reasoning === level ? CheckIcon(h, { className: 'size-3.5' }) : null,
                ),
            ),
          ),
      ),
  )
}

type MainSlot = NonNullable<ModelsPayload['main']>

function phonePicker(
  h: H,
  data: ModelsPayload,
  main: MainSlot,
  model: PickerState,
  props: { readonly typing?: boolean | undefined; readonly tasks?: number | undefined },
) {
  const tasks = props.tasks ?? 0
  const words = 'flex min-w-0 items-center gap-2'
  const doing = props.typing
    ? h.span
        .class(words)
        .children(
          h.span.class('size-2 shrink-0 rounded-full bg-primary'),
          ThinkingIndicator(h, { key: 'pill-thinking' }),
        )
    : tasks > 0
      ? h.a
          .attrs({ href: AppRoute.Tasks.href() })
          .class(words)
          .children(
            h.span.class('size-2 shrink-0 rounded-full bg-amber-600'),
            tasks === 1 ? '1 task running' : `${tasks} tasks running`,
          )
      : null
  return h.div.class('min-w-0').children(
    h.div
      .class(
        'flex h-10 max-w-[230px] items-center rounded-full border border-white/80 bg-card/70 text-[15px] font-semibold shadow-[0_4px_16px_rgba(0,0,0,0.1)] backdrop-blur-[18px] backdrop-saturate-[1.8]',
      )
      .children(
        doing === null ? null : h.span.class('min-w-0 truncate pl-4').children(doing),
        h.button
          .attrs({
            type: 'button',
            'aria-label': `Model: ${modelName(data, main)}`,
            'aria-expanded': model.open ? 'true' : 'false',
          })
          .class(
            cn(
              'flex h-full min-w-0 items-center gap-1.5 rounded-full pr-3.5',
              doing === null ? 'pl-4' : 'pl-2',
              focusRingClassName,
            ),
          )
          .on('click', PickerMessage.Toggled())
          .children(
            doing === null ? h.span.class('truncate').children(modelName(data, main)) : null,
            doing === null && main.reasoning !== 'off'
              ? h.span.class('shrink-0 text-muted-foreground').children(effortName(main.reasoning))
              : null,
            ChevronDownIcon(h, {
              className: 'size-3.5 shrink-0 text-muted-foreground',
              strokeWidth: 2.4,
            }),
          ),
      ),
    model.open ? sheet(h, data, main, model) : null,
  )
}

/** Favourites and providers at the left, their models beside them, and the effort below. */
function sheet(h: H, data: ModelsPayload, main: MainSlot, model: PickerState) {
  const searching = model.query.trim() !== ''
  const shown = visibleModels(data, searching ? { ...model, provider: '' } : model)
  const tile = (
    id: string,
    label: string,
    face: string | View.Content<typeof PickerMessage.Type>,
  ) => {
    const active = !searching && model.provider === id
    return h.button
      .key(id)
      .attrs({ type: 'button', 'aria-label': label, 'aria-pressed': active ? 'true' : 'false' })
      .class(
        cn(
          'grid size-12 shrink-0 place-items-center rounded-[14px] text-[20px] font-bold',
          active ? 'bg-primary/14 text-primary' : 'text-muted-foreground',
          focusRingClassName,
        ),
      )
      .on('click', PickerMessage.Filtered({ provider: id }))
      .children(face)
  }
  const headed = data.providers.find(provider => provider.id === model.provider)
  const heading = searching
    ? 'Results'
    : model.provider === FAVORITES
      ? 'Favourites'
      : headed === undefined
        ? 'All models'
        : providerName(headed)
  return h.div
    .class(
      'fixed inset-x-0 top-[var(--visual-viewport-offset-top,0px)] z-50 flex h-[var(--visual-viewport-height,100dvh)] items-end font-normal',
    )
    .on('keydown', ({ key }) => (key === 'Escape' ? PickerMessage.Closed() : undefined))
    .children(
      h.button
        .attrs({ type: 'button', 'aria-label': 'Close', tabindex: '-1' })
        .class('absolute inset-0 cursor-default bg-black/20')
        .on('click', PickerMessage.Closed()),
      h.div
        .attrs({ role: 'dialog', 'aria-label': 'Choose a model' })
        .class(
          'phone-sheet relative mx-1.5 mb-1.5 flex h-[72%] w-full flex-col rounded-[36px] border border-white/80 bg-card/90 pt-2.5 pb-3 shadow-[0_10px_50px_rgba(0,0,0,0.2)] backdrop-blur-[24px] backdrop-saturate-[1.8]',
        )
        .children(
          h.span
            .attrs({ 'aria-hidden': 'true' })
            .class('mx-auto mb-2 h-[5px] w-9 shrink-0 rounded-full bg-foreground/20'),
          h.div.class('flex min-h-0 flex-1').children(
            h.div
              .class(
                'scrollbar-hide flex w-16 shrink-0 flex-col items-center gap-2 overflow-y-auto border-r border-border py-1',
              )
              .children(
                tile(FAVORITES, 'Favourites', '★'),
                ...chatProviders(data)
                  .filter(provider => provider.models.some(item => item.enabled))
                  .map(provider =>
                    tile(provider.id, providerLabel(provider), ProviderIcon(h, provider, 'size-6')),
                  ),
              ),
            h.div.class('flex min-w-0 flex-1 flex-col px-2.5').children(
              h.div
                .class('min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2')
                .children(
                  h.p
                    .class('px-3 pt-1 pb-2 text-[14px] font-semibold text-muted-foreground')
                    .children(heading),
                  shown.length === 0
                    ? h.p
                        .class('px-3 py-2 text-[15px] text-muted-foreground')
                        .children(
                          searching
                            ? 'No models found'
                            : model.provider === FAVORITES
                              ? 'No favourites yet'
                              : 'No models',
                        )
                    : shown.map(row => sheetRow(h, row, main, model, searching)),
                ),
              h.p
                .class('px-3 pt-2 pb-1.5 text-[14px] font-semibold text-muted-foreground')
                .children('Options'),
              h.label
                .class(
                  'flex h-12 shrink-0 items-center justify-between rounded-2xl bg-secondary pr-2 pl-3.5 text-[16px]',
                )
                .children(
                  'Reasoning',
                  h.select
                    .attrs({ 'aria-label': 'Reasoning' })
                    .value(main.reasoning)
                    .class('bg-transparent text-[16px] font-medium text-primary outline-none')
                    .on('change', ({ value }) => {
                      const level = EFFORTS.find(([id]) => id === value)?.[0]
                      return level === undefined
                        ? undefined
                        : PickerMessage.Picked({ ...main, reasoning: level })
                    })
                    .children(
                      EFFORTS.map(([level, label]) =>
                        h.option
                          .key(level)
                          .attrs({
                            value: level,
                            ...(main.reasoning === level && { selected: '' }),
                          })
                          .children(label),
                      ),
                    ),
                ),
            ),
          ),
          h.label
            .class(
              'mx-5 mt-3 mb-[max(0px,calc(env(safe-area-inset-bottom)-1rem))] flex h-12 shrink-0 items-center gap-2.5 rounded-full border border-border bg-card/80 px-4 shadow-[var(--shadow-card)]',
            )
            .children(
              SearchIcon(h, { className: 'size-[19px] shrink-0' }),
              h.input
                .attrs({
                  type: 'search',
                  placeholder: 'Find a model',
                  'aria-label': 'Find a model',
                })
                .value(model.query)
                .class(
                  'min-w-0 flex-1 bg-transparent text-[16px] outline-none [&::-webkit-search-cancel-button]:hidden',
                )
                .on('input', ({ value }) => PickerMessage.Searched({ query: value })),
            ),
        ),
    )
}

function sheetRow(
  h: H,
  row: ReturnType<typeof visibleModels>[number],
  main: MainSlot,
  model: PickerState,
  searching: boolean,
) {
  const current = main.provider === row.provider && main.model === row.model
  const starred = model.favorites.includes(row.key)
  return h.div
    .key(row.key)
    .class(cn('mb-0.5 flex items-center rounded-[14px]', current && 'bg-primary/12'))
    .children(
      h.button
        .attrs({ type: 'button', 'aria-pressed': current ? 'true' : 'false' })
        .class('flex min-h-12 min-w-0 flex-1 items-center gap-2 pl-3 text-left')
        .on('click', PickerMessage.Picked({ ...main, provider: row.provider, model: row.model }))
        .children(
          h.span
            .class('min-w-0 flex-1')
            .children(
              h.span.class('block truncate text-[16px] font-medium').children(row.name),
              searching || model.provider === FAVORITES
                ? h.span
                    .class('block truncate text-[13px] text-muted-foreground')
                    .children(row.providerLabel)
                : null,
            ),
          current ? CheckIcon(h, { className: 'size-[18px] shrink-0', strokeWidth: 2.4 }) : null,
        ),
      h.button
        .attrs({
          type: 'button',
          'aria-label': starred ? 'Remove from favourites' : 'Add to favourites',
          'aria-pressed': starred ? 'true' : 'false',
        })
        .class('grid h-12 w-11 shrink-0 place-items-center text-[20px] text-primary')
        .on('click', PickerMessage.Starred({ key: row.key }))
        .children(starred ? '★' : '☆'),
    )
}
