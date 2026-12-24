import { Api } from '@blob-1/client/api'
import { Reasoning, type ModelsPayload } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { KeyValueStore } from 'effect/persistence'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { CheckIcon, ChevronDownIcon } from '~/components/icons'
import { focusRingClassName } from '~/components/layout/Page'
import { ModelsQuery, queryValue } from '~/lib/queries'
import { cn } from '~/lib/utils'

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

/** The model and effort the chat uses, chosen from one popover: providers, models, efforts. */
export const ModelPicker = Html.component({
  name: 'ModelPicker',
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
        : $.evolve({ open: true, provider: '', query: '' }).run(LoadFavorites.make({})),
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
          badge(h, main.provider),
          h.span.class('truncate text-[13px] font-medium text-foreground').children(main.model),
          h.span.class('text-xs text-muted-foreground').children(effortName(main.reasoning)),
          ChevronDownIcon(h, { className: 'size-3 shrink-0 text-muted-foreground' }),
        ),
      model.open ? popover(h, data, model) : null,
    )
  },
})

type H = Html.H<typeof PickerMessage.Type>

function badge(h: H, provider: string) {
  return h.span
    .attrs({ 'aria-hidden': 'true' })
    .class(
      'grid size-4 shrink-0 place-items-center rounded bg-primary/10 text-[10px] font-semibold text-primary',
    )
    .children(provider.slice(0, 1).toUpperCase())
}

function popover(h: H, data: ModelsPayload, model: PickerState) {
  const main = data.main
  const providers = data.providers.filter(provider => provider.api !== 'decision')
  const needle = model.query.trim().toLowerCase()
  const rows = providers.flatMap(provider =>
    provider.models
      .filter(item => item.enabled)
      .map(item => ({ provider: provider.id, model: item.id, key: `${provider.id}/${item.id}` })),
  )
  const shown = rows.filter(
    row =>
      (model.provider === '' ||
        (model.provider === FAVORITES
          ? model.favorites.includes(row.key)
          : row.provider === model.provider)) &&
      (needle === '' || row.key.toLowerCase().includes(needle)),
  )
  const filter = (id: string, label: string, face: string) =>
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
              filter(provider.id, provider.id, provider.id.slice(0, 1).toUpperCase()),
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
                              h.span.class('block truncate text-[13px]').children(row.model),
                              h.span
                                .class('block truncate text-[11px] text-muted-foreground')
                                .children(row.provider),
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
