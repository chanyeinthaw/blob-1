import { Api } from '@blob-1/client/api'
import {
  ModelsPayload,
  ProviderApi,
  ProviderItem,
  ProvidersPayload,
  Reasoning,
} from '@blob-1/contracts'
import { Machine } from '@typeonce/effect-machine'
import { Effect, Schema } from 'effect'

import { Notify } from '~/lib/notify'

const ProviderAddDraft = Schema.Struct({
  id: Schema.String,
  api: ProviderApi,
  baseUrl: Schema.String,
  apiKey: Schema.optional(Schema.String),
  models: Schema.optional(Schema.Array(Schema.String)),
})
type ProviderAddDraft = typeof ProviderAddDraft.Type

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
type ModelsMutation = typeof ModelsMutation.Type

const fetchBoth = Effect.gen(function* () {
  const api = yield* Api
  return yield* Effect.all(
    {
      models: api.request('models.get', {}),
      providers: api.request('providers.list', {}),
    },
    { concurrency: 'unbounded' },
  )
})

const refreshBoth = fetchBoth.pipe(Effect.orElseSucceed(() => null))

const runMutation = Effect.fn('Models.mutate')(function* (mutation: ModelsMutation) {
  const api = yield* Api
  const notify = yield* Notify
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
        return api.request('providers.refresh', { id: mutation.id }).pipe(
          Effect.tap(res => notify.success(`Discovered ${res.count} models`)),
          Effect.asVoid,
        )
      case 'removeProvider':
        return api.request('providers.remove', { id: mutation.id }).pipe(Effect.asVoid)
    }
  })()
  return yield* write.pipe(
    Effect.andThen(() => fetchBoth),
    Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))),
  )
})

const addProvider = Effect.fn('Models.addProvider')(function* (draft: ProviderAddDraft) {
  const api = yield* Api
  const notify = yield* Notify
  yield* api.request('providers.add', draft)
  if (!draft.models?.length && draft.api !== 'decision') {
    yield* api
      .request('providers.refresh', { id: draft.id })
      .pipe(
        Effect.catch(error =>
          notify.error('Saved provider. Model discovery failed. ' + error.message),
        ),
      )
  }
  return yield* fetchBoth
})

const updateProviderKey = Effect.fn('Models.updateProviderKey')(function* (args: {
  readonly id: string
  readonly apiKey: string
}) {
  const api = yield* Api
  const notify = yield* Notify
  if (args.apiKey === '') {
    yield* api.request('providers.clearKey', { id: args.id })
  } else {
    yield* api.request('providers.setKey', { id: args.id, apiKey: args.apiKey })
  }
  yield* notify.success('API key updated')
  return yield* fetchBoth
})

export const ModelsInput = Schema.Struct({
  models: ModelsPayload,
  providers: ProvidersPayload,
})
export type ModelsInput = typeof ModelsInput.Type

export const ModelsStates = Machine.state({
  type: 'parallel',
  fields: {
    models: ModelsPayload,
    providers: Schema.Array(ProviderItem),
    refreshingProviderId: Schema.NullOr(Schema.String),
  },
  states: {
    Sync: {
      states: {
        Idle: {},
        Refreshing: {},
      },
    },
    Action: {
      states: {
        Idle: {},
        Working: { fields: { mutation: ModelsMutation } },
      },
    },
    AddProvider: {
      states: {
        Closed: {},
        Open: { fields: { error: Schema.NullOr(Schema.String) } },
        Submitting: { fields: { draft: ProviderAddDraft } },
      },
    },
    KeyDialog: {
      states: {
        Closed: {},
        Open: { fields: { provider: ProviderItem, error: Schema.NullOr(Schema.String) } },
        Submitting: { fields: { provider: ProviderItem, apiKey: Schema.String } },
      },
    },
  },
})

export const ModelsEvents = Machine.events({
  Refresh: {},
  SetMain: { provider: Schema.String, model: Schema.String, reasoning: Reasoning },
  SetCompaction: {
    provider: Schema.optional(Schema.String),
    model: Schema.optional(Schema.String),
    reasoning: Schema.optional(Reasoning),
  },
  SetUtility: {
    provider: Schema.optional(Schema.String),
    model: Schema.optional(Schema.String),
    reasoning: Schema.optional(Reasoning),
  },
  SetDecision: { provider: Schema.optional(Schema.String), model: Schema.optional(Schema.String) },
  SetEnabled: { provider: Schema.String, model: Schema.String, enabled: Schema.Boolean },
  SetImages: { provider: Schema.String, model: Schema.String, images: Schema.Boolean },
  SetLimit: {
    provider: Schema.String,
    model: Schema.String,
    limit: Schema.NullOr(Schema.Finite),
  },
  SetProviderApi: { id: Schema.String, api: ProviderApi },
  RefreshProvider: { id: Schema.String },
  RemoveProvider: { id: Schema.String },
  OpenAddProvider: {},
  CloseAddProvider: {},
  SubmitAddProvider: { draft: ProviderAddDraft },
  OpenKeyDialog: { provider: ProviderItem },
  CloseKeyDialog: {},
  SubmitKey: { apiKey: Schema.String },
})

/** Manages combined Models & Providers state, roles, catalog toggles, and provider CRUD. */
export const ModelsMachine = Machine.make({
  id: 'Models',
  root: ModelsStates,
  events: ModelsEvents,
  input: ModelsInput,
  effects: { refreshBoth, runMutation, addProvider, updateProviderKey },
}).handle({
  root: ({ input }) => ({
    models: input.models,
    providers: input.providers.providers,
    refreshingProviderId: null,
  }),
  states: {
    Sync: {
      initial: { target: 'Sync.Idle' },
      states: {
        Idle: { on: { Refresh: { target: 'Sync.Refreshing' } } },
        Refreshing: {
          invoke: {
            src: 'refreshBoth',
            onDone: {
              target: 'Sync.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update:
                  output === null
                    ? root
                    : { ...root, models: output.models, providers: output.providers.providers },
              }),
            },
          },
        },
      },
    },
    Action: {
      initial: { target: 'Action.Idle' },
      states: {
        Idle: {
          on: {
            SetMain: {
              target: 'Action.Working',
              data: ({ event }) => ({
                mutation: {
                  kind: 'setMain',
                  provider: event.provider,
                  model: event.model,
                  reasoning: event.reasoning,
                },
              }),
            },
            SetCompaction: {
              target: 'Action.Working',
              data: ({ event }) => ({
                mutation: {
                  kind: 'setCompaction',
                  provider: event.provider,
                  model: event.model,
                  reasoning: event.reasoning,
                },
              }),
            },
            SetUtility: {
              target: 'Action.Working',
              data: ({ event }) => ({
                mutation: {
                  kind: 'setUtility',
                  provider: event.provider,
                  model: event.model,
                  reasoning: event.reasoning,
                },
              }),
            },
            SetDecision: {
              target: 'Action.Working',
              data: ({ event }) => ({
                mutation: {
                  kind: 'setDecision',
                  provider: event.provider,
                  model: event.model,
                },
              }),
            },
            SetEnabled: {
              target: 'Action.Working',
              data: ({ event }) => ({
                mutation: {
                  kind: 'setEnabled',
                  provider: event.provider,
                  model: event.model,
                  enabled: event.enabled,
                },
              }),
            },
            SetImages: {
              target: 'Action.Working',
              data: ({ event }) => ({
                mutation: {
                  kind: 'setImages',
                  provider: event.provider,
                  model: event.model,
                  images: event.images,
                },
              }),
            },
            SetLimit: {
              target: 'Action.Working',
              data: ({ event }) => ({
                mutation: {
                  kind: 'setLimit',
                  provider: event.provider,
                  model: event.model,
                  limit: event.limit,
                },
              }),
            },
            SetProviderApi: {
              target: 'Action.Working',
              data: ({ event }) => ({
                mutation: { kind: 'setProviderApi', id: event.id, api: event.api },
              }),
            },
            RefreshProvider: {
              target: 'Action.Working',
              update: 'root',
              data: ({ root, event }) => ({
                target: { mutation: { kind: 'refreshProvider', id: event.id } },
                update: { ...root, refreshingProviderId: event.id },
              }),
            },
            RemoveProvider: {
              target: 'Action.Working',
              data: ({ event }) => ({
                mutation: { kind: 'removeProvider', id: event.id },
              }),
            },
          },
        },
        Working: {
          invoke: {
            src: 'runMutation',
            input: ({ state }) => state.mutation,
            onDone: {
              target: 'Action.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update:
                  output === null
                    ? { ...root, refreshingProviderId: null }
                    : {
                        models: output.models,
                        providers: output.providers.providers,
                        refreshingProviderId: null,
                      },
              }),
            },
          },
        },
      },
    },
    AddProvider: {
      initial: { target: 'AddProvider.Closed' },
      states: {
        Closed: {
          on: {
            OpenAddProvider: { target: 'AddProvider.Open', data: () => ({ error: null }) },
            SubmitAddProvider: {
              target: 'AddProvider.Submitting',
              data: ({ event }) => ({ draft: event.draft }),
            },
          },
        },
        Open: {
          on: {
            CloseAddProvider: { target: 'AddProvider.Closed' },
            SubmitAddProvider: {
              target: 'AddProvider.Submitting',
              data: ({ event }) => ({ draft: event.draft }),
            },
          },
        },
        Submitting: {
          invoke: {
            src: 'addProvider',
            input: ({ state }) => state.draft,
            onDone: {
              target: 'AddProvider.Closed',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: {
                  ...root,
                  models: output.models,
                  providers: output.providers.providers,
                },
              }),
            },
            onFailure: {
              target: 'AddProvider.Open',
              data: ({ error }) => ({ error: error.message }),
            },
          },
        },
      },
    },
    KeyDialog: {
      initial: { target: 'KeyDialog.Closed' },
      states: {
        Closed: {
          on: {
            OpenKeyDialog: {
              target: 'KeyDialog.Open',
              data: ({ event }) => ({ provider: event.provider, error: null }),
            },
          },
        },
        Open: {
          on: {
            CloseKeyDialog: { target: 'KeyDialog.Closed' },
            SubmitKey: {
              target: 'KeyDialog.Submitting',
              data: ({ state, event }) => ({ provider: state.provider, apiKey: event.apiKey }),
            },
          },
        },
        Submitting: {
          invoke: {
            src: 'updateProviderKey',
            input: ({ state }) => ({ id: state.provider.id, apiKey: state.apiKey }),
            onDone: {
              target: 'KeyDialog.Closed',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: {
                  ...root,
                  models: output.models,
                  providers: output.providers.providers,
                },
              }),
            },
            onFailure: {
              target: 'KeyDialog.Open',
              data: ({ state, error }) => ({ provider: state.provider, error: error.message }),
            },
          },
        },
      },
    },
  },
})
