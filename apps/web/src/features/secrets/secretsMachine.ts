import { Api } from '@blob-1/client/api'
import { SecretItem, SecretsPayload } from '@blob-1/contracts'
import { Machine } from '@typeonce/effect-machine'
import { Effect, Schema } from 'effect'

import { Notify } from '~/lib/notify'

const fetchSecrets = Effect.gen(function* () {
  const api = yield* Api
  return yield* api.request('secrets.list', {}).pipe(Effect.orElseSucceed(() => null))
})

const saveSecret = Effect.fn('Secrets.set')(function* (args: {
  readonly name: string
  readonly value: string
}) {
  const api = yield* Api
  const notify = yield* Notify
  yield* api.request('secrets.set', args)
  yield* notify.success(`Saved ${args.name}`)
  return yield* api.request('secrets.list', {})
})

const removeSecret = Effect.fn('Secrets.remove')(function* (name: string) {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api.request('secrets.remove', { name }).pipe(
    Effect.flatMap(() => api.request('secrets.list', {})),
    Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))),
  )
})

const requestLink = Effect.fn('Secrets.requestLink')(function* (name: string) {
  const api = yield* Api
  return yield* api.request('secrets.requestLink', { name })
})

export const SecretsInput = SecretsPayload
export type SecretsInput = typeof SecretsInput.Type

export const SecretsStates = Machine.state({
  type: 'parallel',
  fields: {
    publicUrl: Schema.NullOr(Schema.String),
    secrets: Schema.Array(SecretItem),
    linkUrl: Schema.NullOr(Schema.String),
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
        Removing: { fields: { name: Schema.String } },
      },
    },
    Add: {
      states: {
        Closed: {},
        Open: { fields: { error: Schema.NullOr(Schema.String) } },
        Saving: { fields: { name: Schema.String, value: Schema.String } },
        RequestingLink: { fields: { name: Schema.String } },
      },
    },
  },
})

export const SecretsEvents = Machine.events({
  Refresh: {},
  OpenAdd: {},
  CloseAdd: {},
  Save: { name: Schema.String, value: Schema.String },
  RequestLink: { name: Schema.String },
  DismissLink: {},
  Remove: { name: Schema.String },
})

/** Manages write-only secrets, deletion, and one-time secret request links. */
export const SecretsMachine = Machine.make({
  id: 'Secrets',
  root: SecretsStates,
  events: SecretsEvents,
  input: SecretsInput,
  effects: { fetchSecrets, saveSecret, removeSecret, requestLink },
}).handle({
  root: ({ input }) => ({
    publicUrl: input.publicUrl,
    secrets: input.secrets,
    linkUrl: null,
  }),
  on: {
    DismissLink: {
      update: 'root',
      data: ({ root }) => ({ ...root, linkUrl: null }),
    },
  },
  states: {
    Sync: {
      initial: { target: 'Sync.Idle' },
      states: {
        Idle: { on: { Refresh: { target: 'Sync.Refreshing' } } },
        Refreshing: {
          invoke: {
            src: 'fetchSecrets',
            onDone: {
              target: 'Sync.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update:
                  output === null
                    ? root
                    : { ...root, publicUrl: output.publicUrl, secrets: output.secrets },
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
            Remove: {
              target: 'Action.Removing',
              data: ({ event }) => ({ name: event.name }),
            },
          },
        },
        Removing: {
          invoke: {
            src: 'removeSecret',
            input: ({ state }) => state.name,
            onDone: {
              target: 'Action.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update:
                  output === null
                    ? root
                    : { ...root, publicUrl: output.publicUrl, secrets: output.secrets },
              }),
            },
          },
        },
      },
    },
    Add: {
      initial: { target: 'Add.Closed' },
      states: {
        Closed: {
          on: {
            OpenAdd: {
              target: 'Add.Open',
              data: () => ({ error: null }),
            },
          },
        },
        Open: {
          on: {
            CloseAdd: { target: 'Add.Closed' },
            Save: {
              target: 'Add.Saving',
              data: ({ event }) => ({ name: event.name, value: event.value }),
            },
            RequestLink: {
              target: 'Add.RequestingLink',
              data: ({ event }) => ({ name: event.name }),
            },
          },
        },
        Saving: {
          invoke: {
            src: 'saveSecret',
            input: ({ state }) => ({ name: state.name, value: state.value }),
            onDone: {
              target: 'Add.Closed',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: { ...root, publicUrl: output.publicUrl, secrets: output.secrets },
              }),
            },
            onFailure: {
              target: 'Add.Open',
              data: ({ error }) => ({ error: error.message }),
            },
          },
        },
        RequestingLink: {
          invoke: {
            src: 'requestLink',
            input: ({ state }) => state.name,
            onDone: {
              target: 'Add.Closed',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: { ...root, linkUrl: output.url },
              }),
            },
            onFailure: {
              target: 'Add.Open',
              data: ({ error }) => ({ error: error.message }),
            },
          },
        },
      },
    },
  },
})
