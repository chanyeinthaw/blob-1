import { Provider, ProviderApi } from '@blob-1/contracts'
import { Machine } from '@typeonce/effect-machine'
import { Effect, Schema } from 'effect'

import { Api } from '~/lib/client/api.ts'
import { Notify } from '~/lib/notify.ts'

const ProviderOp = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal('add'),
    id: Schema.String,
    api: ProviderApi,
    baseUrl: Schema.String,
    apiKey: Schema.NullOr(Schema.String),
    models: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal('setKey'),
    id: Schema.String,
    apiKey: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({ kind: Schema.Literal('remove'), id: Schema.String }),
])
type ProviderOp = typeof ProviderOp.Type

const fetchProviders = Effect.gen(function* () {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api
    .request('providers.list', {})
    .pipe(Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))))
})

const mutateProvider = Effect.fn('SettingsProviders.mutate')(function* (op: ProviderOp) {
  const api = yield* Api
  switch (op.kind) {
    case 'add':
      return yield* api.request('providers.add', {
        id: op.id,
        api: op.api,
        baseUrl: op.baseUrl,
        apiKey: op.apiKey,
        models: op.models,
      })
    case 'setKey':
      return yield* api.request('providers.setKey', { id: op.id, apiKey: op.apiKey })
    case 'remove':
      return yield* api.request('providers.remove', { id: op.id })
  }
})

const ProvidersInput = Schema.Struct({ providers: Schema.Array(Provider) })
type ProvidersInput = typeof ProvidersInput.Type

const ProvidersStates = Machine.state({
  type: 'parallel',
  fields: {
    providers: Schema.Array(Provider),
    error: Schema.NullOr(Schema.String),
    mutationSeq: Schema.Finite,
    completedSeq: Schema.Finite,
  },
  states: {
    Sync: {
      states: {
        Idle: {},
        Refreshing: { fields: { mutationSeq: Schema.Finite } },
      },
    },
    Action: { states: { Idle: {}, Working: { fields: { op: ProviderOp } } } },
  },
})

export const ProvidersEvents = Machine.events({
  Refresh: {},
  Add: {
    id: Schema.String,
    api: ProviderApi,
    baseUrl: Schema.String,
    apiKey: Schema.NullOr(Schema.String),
    models: Schema.Array(Schema.String),
  },
  SetKey: { id: Schema.String, apiKey: Schema.NullOr(Schema.String) },
  Remove: { id: Schema.String },
  ClearError: {},
})

export const ProvidersMachine = Machine.make({
  id: 'SettingsProviders',
  root: ProvidersStates,
  events: ProvidersEvents,
  input: ProvidersInput,
  effects: { fetchProviders, mutateProvider },
}).handle({
  root: ({ input }) => ({
    providers: input.providers,
    error: null,
    mutationSeq: 0,
    completedSeq: 0,
  }),
  on: {
    ClearError: { update: 'root', data: ({ root }) => ({ ...root, error: null }) },
  },
  states: {
    Sync: {
      initial: { target: 'Sync.Idle' },
      states: {
        Idle: {
          on: {
            Refresh: {
              target: 'Sync.Refreshing',
              data: ({ root }) => ({ mutationSeq: root.mutationSeq }),
            },
          },
        },
        Refreshing: {
          invoke: {
            src: 'fetchProviders',
            onDone: {
              target: 'Sync.Idle',
              update: 'root',
              data: ({ root, state, output }) => ({
                target: undefined,
                update:
                  output !== null && state.mutationSeq === root.mutationSeq
                    ? { ...root, providers: output }
                    : root,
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
            Add: {
              target: 'Action.Working',
              update: 'root',
              data: ({ event, root }) => ({
                target: { op: { kind: 'add', ...event } },
                update: { ...root, error: null, mutationSeq: root.mutationSeq + 1 },
              }),
            },
            SetKey: {
              target: 'Action.Working',
              update: 'root',
              data: ({ event, root }) => ({
                target: { op: { kind: 'setKey', ...event } },
                update: { ...root, error: null, mutationSeq: root.mutationSeq + 1 },
              }),
            },
            Remove: {
              target: 'Action.Working',
              update: 'root',
              data: ({ event, root }) => ({
                target: { op: { kind: 'remove', ...event } },
                update: { ...root, error: null, mutationSeq: root.mutationSeq + 1 },
              }),
            },
          },
        },
        Working: {
          invoke: {
            src: 'mutateProvider',
            input: ({ state }) => state.op,
            onDone: {
              target: 'Action.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: {
                  ...root,
                  providers: output,
                  mutationSeq: root.mutationSeq + 1,
                  completedSeq: root.completedSeq + 1,
                },
              }),
            },
            onFailure: {
              target: 'Action.Idle',
              update: 'root',
              data: ({ root, error }) => ({
                target: undefined,
                update: {
                  ...root,
                  error: error.message,
                  mutationSeq: root.mutationSeq + 1,
                  completedSeq: root.completedSeq + 1,
                },
              }),
            },
          },
        },
      },
    },
  },
})
