import { AgentPlugin } from '@blob-1/contracts'
import { Machine } from '@typeonce/effect-machine'
import { Effect, Schema } from 'effect'

import { Api } from '~/lib/client/api.ts'
import { Notify } from '~/lib/notify.ts'

const PluginOp = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal('setEnabled'),
    name: Schema.String,
    enabled: Schema.Boolean,
  }),
  Schema.Struct({ kind: Schema.Literal('rollback'), name: Schema.String, version: Schema.Finite }),
  Schema.Struct({ kind: Schema.Literal('reload'), name: Schema.String }),
])
type PluginOp = typeof PluginOp.Type

const fetchPlugins = Effect.fn('Settings.fetchPlugins')(function* (agentId: string) {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api
    .request('plugins.list', { agentId })
    .pipe(Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))))
})

const mutatePlugin = Effect.fn('SettingsPlugins.mutate')(function* (input: {
  readonly agentId: string
  readonly op: PluginOp
}) {
  const api = yield* Api
  const effect =
    input.op.kind === 'setEnabled'
      ? api.request('plugins.setEnabled', {
          agentId: input.agentId,
          name: input.op.name,
          enabled: input.op.enabled,
        })
      : input.op.kind === 'rollback'
        ? api.request('plugins.rollback', {
            agentId: input.agentId,
            name: input.op.name,
            version: input.op.version,
          })
        : api.request('plugins.reload', {
            agentId: input.agentId,
            name: input.op.name,
          })
  const notify = yield* Notify
  return yield* effect.pipe(Effect.tapError(error => notify.error(error.message)))
})

const PluginsInput = Schema.Struct({
  agentId: Schema.String,
  plugins: Schema.Array(AgentPlugin),
})
type PluginsInput = typeof PluginsInput.Type

const PluginsStates = Machine.state({
  type: 'parallel',
  fields: {
    agentId: Schema.String,
    plugins: Schema.Array(AgentPlugin),
    mutationSeq: Schema.Finite,
  },
  states: {
    Sync: {
      states: {
        Idle: {},
        Refreshing: { fields: { mutationSeq: Schema.Finite } },
      },
    },
    Action: { states: { Idle: {}, Working: { fields: { op: PluginOp } } } },
  },
})

export const PluginsEvents = Machine.events({
  Refresh: {},
  SetEnabled: { name: Schema.String, enabled: Schema.Boolean },
  Rollback: { name: Schema.String, version: Schema.Finite },
  Reload: { name: Schema.String },
})

export const PluginsMachine = Machine.make({
  id: 'SettingsPlugins',
  root: PluginsStates,
  events: PluginsEvents,
  input: PluginsInput,
  effects: { fetchPlugins, mutatePlugin },
}).handle({
  root: ({ input }) => ({ agentId: input.agentId, plugins: input.plugins, mutationSeq: 0 }),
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
            src: 'fetchPlugins',
            input: ({ root }) => root.agentId,
            onDone: {
              target: 'Sync.Idle',
              update: 'root',
              data: ({ root, state, output }) => ({
                target: undefined,
                update:
                  output !== null && state.mutationSeq === root.mutationSeq
                    ? { ...root, plugins: output }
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
                target: { op: { kind: 'setEnabled', name: event.name, enabled: event.enabled } },
                update: { ...root, mutationSeq: root.mutationSeq + 1 },
              }),
            },
            Rollback: {
              target: 'Action.Working',
              update: 'root',
              data: ({ event, root }) => ({
                target: { op: { kind: 'rollback', name: event.name, version: event.version } },
                update: { ...root, mutationSeq: root.mutationSeq + 1 },
              }),
            },
            Reload: {
              target: 'Action.Working',
              update: 'root',
              data: ({ event, root }) => ({
                target: { op: { kind: 'reload', name: event.name } },
                update: { ...root, mutationSeq: root.mutationSeq + 1 },
              }),
            },
          },
        },
        Working: {
          invoke: {
            src: 'mutatePlugin',
            input: ({ root, state }) => ({ agentId: root.agentId, op: state.op }),
            onDone: {
              target: 'Action.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: { ...root, plugins: output, mutationSeq: root.mutationSeq + 1 },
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
