import { ModelCatalog } from '@blob-1/contracts'
import { Machine } from '@typeonce/effect-machine'
import { Effect, Schema } from 'effect'

import { Api } from '~/lib/client/api.ts'
import { Notify } from '~/lib/notify.ts'

const fetchCatalog = Effect.gen(function* () {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api
    .request('models.catalog', {})
    .pipe(Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))))
})

const setEnabled = Effect.fn('SettingsCatalog.setEnabled')(function* (input: {
  readonly provider: string
  readonly model: string
  readonly enabled: boolean
}) {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api
    .request('models.setEnabled', input)
    .pipe(Effect.tapError(error => notify.error(error.message)))
})

const CatalogInput = ModelCatalog
type CatalogInput = typeof CatalogInput.Type

const CatalogStates = Machine.state({
  type: 'parallel',
  fields: { catalog: ModelCatalog, mutationSeq: Schema.Finite },
  states: {
    Sync: {
      states: {
        Idle: {},
        Refreshing: { fields: { mutationSeq: Schema.Finite } },
      },
    },
    Action: {
      states: {
        Idle: {},
        Working: {
          fields: { provider: Schema.String, model: Schema.String, enabled: Schema.Boolean },
        },
      },
    },
  },
})

export const CatalogEvents = Machine.events({
  Refresh: {},
  SetEnabled: { provider: Schema.String, model: Schema.String, enabled: Schema.Boolean },
})

export const CatalogMachine = Machine.make({
  id: 'SettingsCatalog',
  root: CatalogStates,
  events: CatalogEvents,
  input: CatalogInput,
  effects: { fetchCatalog, setEnabled },
}).handle({
  root: ({ input }) => ({ catalog: input, mutationSeq: 0 }),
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
            src: 'fetchCatalog',
            onDone: {
              target: 'Sync.Idle',
              update: 'root',
              data: ({ root, state, output }) => ({
                target: undefined,
                update:
                  output !== null && state.mutationSeq === root.mutationSeq
                    ? { ...root, catalog: output }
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
            SetEnabled: {
              target: 'Action.Working',
              update: 'root',
              data: ({ event, root }) => ({
                target: { provider: event.provider, model: event.model, enabled: event.enabled },
                update: { ...root, mutationSeq: root.mutationSeq + 1 },
              }),
            },
          },
        },
        Working: {
          invoke: {
            src: 'setEnabled',
            input: ({ state }) => state,
            onDone: {
              target: 'Action.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: { ...root, catalog: output, mutationSeq: root.mutationSeq + 1 },
              }),
            },
            onFailure: {
              target: 'Action.Idle',
              update: 'root',
              data: ({ root }) => ({
                target: undefined,
                update: { ...root, mutationSeq: root.mutationSeq + 1 },
              }),
            },
          },
        },
      },
    },
  },
})
