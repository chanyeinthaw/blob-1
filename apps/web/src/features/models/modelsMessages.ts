import { Api } from '@blob-1/client/api'
import { ProviderApi, ProviderItem, Reasoning } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { ModelsQuery, ProvidersQuery } from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'

export const ModelsTab = Schema.Literals(['providers', 'models', 'roles'])

export type ModelsTab = typeof ModelsTab.Type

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

export const ModelsMessage = UiSchema.TaggedEnum({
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
