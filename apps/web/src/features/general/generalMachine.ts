import { Api } from '@blob-1/client/api'
import { GeneralPayload } from '@blob-1/contracts'
import { Machine } from '@typeonce/effect-machine'
import { Effect, Schema } from 'effect'

import { Notify } from '~/lib/notify'

const GeneralAction = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('setInstructions'), text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('resetInstructions') }),
  Schema.Struct({ kind: Schema.Literal('setTimezone'), timezone: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('setWebHome'), enabled: Schema.Boolean }),
])
type GeneralAction = typeof GeneralAction.Type

const fetchGeneral = Effect.gen(function* () {
  const api = yield* Api
  return yield* api.request('general.get', {}).pipe(Effect.orElseSucceed(() => null))
})

const runGeneralAction = Effect.fn('General.mutate')(function* (action: GeneralAction) {
  const api = yield* Api
  const notify = yield* Notify
  const write = (() => {
    switch (action.kind) {
      case 'setInstructions':
        return api.request('general.setInstructions', { text: action.text })
      case 'resetInstructions':
        return api.request('general.resetInstructions', {})
      case 'setTimezone':
        return api.request('general.setTimezone', { timezone: action.timezone })
      case 'setWebHome':
        return api.request('general.setWebHome', { enabled: action.enabled })
    }
  })()
  return yield* write.pipe(
    Effect.flatMap(() => api.request('general.get', {})),
    Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))),
  )
})

export const GeneralInput = GeneralPayload
export type GeneralInput = typeof GeneralInput.Type

export const GeneralStates = Machine.state({
  type: 'parallel',
  fields: {
    data: GeneralPayload,
    saving: Schema.Boolean,
  },
  states: {
    Sync: {
      states: {
        Idle: {},
        Refreshing: {},
      },
    },
    Mutation: {
      states: {
        Idle: {},
        Working: { fields: { action: GeneralAction } },
      },
    },
  },
})

export const GeneralEvents = Machine.events({
  Refresh: {},
  SaveInstructions: { text: Schema.String },
  ResetInstructions: {},
  SetTimezone: { timezone: Schema.String },
  SetWebHome: { enabled: Schema.Boolean },
})

/** Manages General page settings (instructions, timezone, web-home) in Effect. */
export const GeneralMachine = Machine.make({
  id: 'General',
  root: GeneralStates,
  events: GeneralEvents,
  input: GeneralInput,
  effects: { fetchGeneral, runGeneralAction },
}).handle({
  root: ({ input }) => ({ data: input, saving: false }),
  states: {
    Sync: {
      initial: { target: 'Sync.Idle' },
      states: {
        Idle: {
          on: {
            Refresh: { target: 'Sync.Refreshing' },
          },
        },
        Refreshing: {
          invoke: {
            src: 'fetchGeneral',
            onDone: {
              target: 'Sync.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: output === null ? root : { ...root, data: output },
              }),
            },
          },
        },
      },
    },
    Mutation: {
      initial: { target: 'Mutation.Idle' },
      states: {
        Idle: {
          on: {
            SaveInstructions: {
              target: 'Mutation.Working',
              update: 'root',
              data: ({ root, event }) => ({
                target: { action: { kind: 'setInstructions', text: event.text } },
                update: { ...root, saving: true },
              }),
            },
            ResetInstructions: {
              target: 'Mutation.Working',
              update: 'root',
              data: ({ root }) => ({
                target: { action: { kind: 'resetInstructions' } },
                update: { ...root, saving: true },
              }),
            },
            SetTimezone: {
              target: 'Mutation.Working',
              update: 'root',
              data: ({ root, event }) => ({
                target: { action: { kind: 'setTimezone', timezone: event.timezone } },
                update: { ...root, saving: true },
              }),
            },
            SetWebHome: {
              target: 'Mutation.Working',
              update: 'root',
              data: ({ root, event }) => ({
                target: { action: { kind: 'setWebHome', enabled: event.enabled } },
                update: { ...root, saving: true },
              }),
            },
          },
        },
        Working: {
          invoke: {
            src: 'runGeneralAction',
            input: ({ state }) => state.action,
            onDone: {
              target: 'Mutation.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update:
                  output === null ? { ...root, saving: false } : { data: output, saving: false },
              }),
            },
          },
        },
      },
    },
  },
})
