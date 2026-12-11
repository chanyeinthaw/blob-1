import { AgentSummary } from '@blob-1/contracts'
import { Machine } from '@typeonce/effect-machine'
import { Effect, Schema } from 'effect'

import { Api } from '~/lib/client/api.ts'
import { Notify } from '~/lib/notify.ts'

const fetchAgents = Effect.gen(function* () {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api
    .request('agents.list', {})
    .pipe(Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))))
})

const AgentOp = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('create'), id: Schema.String, name: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('rename'), id: Schema.String, name: Schema.String }),
])
type AgentOp = typeof AgentOp.Type

const mutateAgent = Effect.fn('Agents.mutate')(function* (op: AgentOp) {
  const api = yield* Api
  const write =
    op.kind === 'create'
      ? api.request('agents.create', { id: op.id, name: op.name })
      : api.request('agents.rename', { id: op.id, name: op.name })
  const notify = yield* Notify
  return yield* write.pipe(
    Effect.tapError(error => (op.kind === 'rename' ? notify.error(error.message) : Effect.void)),
  )
})

export const AgentsInput = Schema.Array(AgentSummary)
export type AgentsInput = typeof AgentsInput.Type

const AgentsStates = Machine.state({
  type: 'parallel',
  fields: {
    agents: Schema.Array(AgentSummary),
    createError: Schema.NullOr(Schema.String),
    lastCreatedId: Schema.NullOr(Schema.String),
    mutationSeq: Schema.Finite,
  },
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
        Working: { fields: { op: AgentOp } },
      },
    },
  },
})

export const AgentsEvents = Machine.events({
  Refresh: {},
  Create: { id: Schema.String, name: Schema.String },
  Rename: { id: Schema.String, name: Schema.String },
  ClearCreateState: {},
})

export const AgentsMachine = Machine.make({
  id: 'Agents',
  root: AgentsStates,
  events: AgentsEvents,
  input: AgentsInput,
  effects: { fetchAgents, mutateAgent },
}).handle({
  root: ({ input }) => ({
    agents: input,
    createError: null,
    lastCreatedId: null,
    mutationSeq: 0,
  }),
  on: {
    ClearCreateState: {
      update: 'root',
      data: ({ root }) => ({ ...root, createError: null, lastCreatedId: null }),
    },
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
            src: 'fetchAgents',
            onDone: {
              target: 'Sync.Idle',
              update: 'root',
              data: ({ root, state, output }) => ({
                target: undefined,
                update:
                  output !== null && state.mutationSeq === root.mutationSeq
                    ? { ...root, agents: output }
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
            Create: {
              target: 'Action.Working',
              update: 'root',
              data: ({ event, root }) => ({
                target: { op: { kind: 'create', id: event.id, name: event.name } },
                update: {
                  ...root,
                  createError: null,
                  lastCreatedId: null,
                  mutationSeq: root.mutationSeq + 1,
                },
              }),
            },
            Rename: {
              target: 'Action.Working',
              update: 'root',
              data: ({ event, root }) => ({
                target: { op: { kind: 'rename', id: event.id, name: event.name } },
                update: { ...root, mutationSeq: root.mutationSeq + 1 },
              }),
            },
          },
        },
        Working: {
          invoke: {
            src: 'mutateAgent',
            input: ({ state }) => state.op,
            onDone: {
              target: 'Action.Idle',
              update: 'root',
              data: ({ root, state, output }) => ({
                target: undefined,
                update: {
                  ...root,
                  agents: output,
                  lastCreatedId: state.op.kind === 'create' ? state.op.id : root.lastCreatedId,
                  mutationSeq: root.mutationSeq + 1,
                },
              }),
            },
            onFailure: {
              target: 'Action.Idle',
              update: 'root',
              data: ({ root, state, error }) => ({
                target: undefined,
                update: {
                  ...root,
                  createError: state.op.kind === 'create' ? error.message : root.createError,
                  mutationSeq: root.mutationSeq + 1,
                },
              }),
            },
          },
        },
      },
    },
  },
})
