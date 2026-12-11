import { AgentModels, DecisionSlot, Slot } from '@blob-1/contracts'
import { Machine } from '@typeonce/effect-machine'
import { Effect, Schema } from 'effect'

import { Api } from '~/lib/client/api.ts'
import { Notify } from '~/lib/notify.ts'

const RoleOp = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('main'), slot: Schema.NullOr(Slot) }),
  Schema.Struct({ kind: Schema.Literal('compaction'), slot: Schema.NullOr(Slot) }),
  Schema.Struct({ kind: Schema.Literal('utility'), slot: Schema.NullOr(Slot) }),
  Schema.Struct({ kind: Schema.Literal('decision'), slot: Schema.NullOr(DecisionSlot) }),
])
type RoleOp = typeof RoleOp.Type

const fetchRoles = Effect.fn('Settings.fetchRoles')(function* (agentId: string) {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api
    .request('agents.models.get', { agentId })
    .pipe(Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))))
})

const mutateRole = Effect.fn('SettingsRoles.mutate')(function* (input: {
  readonly agentId: string
  readonly op: RoleOp
}) {
  const api = yield* Api
  const effect =
    input.op.kind === 'decision'
      ? api.request('agents.models.setDecision', { agentId: input.agentId, slot: input.op.slot })
      : input.op.kind === 'main'
        ? api.request('agents.models.setMain', { agentId: input.agentId, slot: input.op.slot })
        : input.op.kind === 'compaction'
          ? api.request('agents.models.setCompaction', {
              agentId: input.agentId,
              slot: input.op.slot,
            })
          : api.request('agents.models.setUtility', { agentId: input.agentId, slot: input.op.slot })
  const notify = yield* Notify
  return yield* effect.pipe(Effect.tapError(error => notify.error(error.message)))
})

const RolesInput = Schema.Struct({ agentId: Schema.String, roles: AgentModels })
type RolesInput = typeof RolesInput.Type

const RolesStates = Machine.state({
  type: 'parallel',
  fields: { agentId: Schema.String, roles: AgentModels, mutationSeq: Schema.Finite },
  states: {
    Sync: {
      states: {
        Idle: {},
        Refreshing: { fields: { mutationSeq: Schema.Finite } },
      },
    },
    Action: { states: { Idle: {}, Working: { fields: { op: RoleOp } } } },
  },
})

export const RolesEvents = Machine.events({
  Refresh: {},
  SetMain: { slot: Schema.NullOr(Slot) },
  SetCompaction: { slot: Schema.NullOr(Slot) },
  SetUtility: { slot: Schema.NullOr(Slot) },
  SetDecision: { slot: Schema.NullOr(DecisionSlot) },
})

export const RolesMachine = Machine.make({
  id: 'SettingsRoles',
  root: RolesStates,
  events: RolesEvents,
  input: RolesInput,
  effects: { fetchRoles, mutateRole },
}).handle({
  root: ({ input }) => ({ agentId: input.agentId, roles: input.roles, mutationSeq: 0 }),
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
            src: 'fetchRoles',
            input: ({ root }) => root.agentId,
            onDone: {
              target: 'Sync.Idle',
              update: 'root',
              data: ({ root, state, output }) => ({
                target: undefined,
                update:
                  output !== null && state.mutationSeq === root.mutationSeq
                    ? { ...root, roles: output }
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
            SetMain: {
              target: 'Action.Working',
              update: 'root',
              data: ({ event, root }) => ({
                target: { op: { kind: 'main', slot: event.slot } },
                update: { ...root, mutationSeq: root.mutationSeq + 1 },
              }),
            },
            SetCompaction: {
              target: 'Action.Working',
              update: 'root',
              data: ({ event, root }) => ({
                target: { op: { kind: 'compaction', slot: event.slot } },
                update: { ...root, mutationSeq: root.mutationSeq + 1 },
              }),
            },
            SetUtility: {
              target: 'Action.Working',
              update: 'root',
              data: ({ event, root }) => ({
                target: { op: { kind: 'utility', slot: event.slot } },
                update: { ...root, mutationSeq: root.mutationSeq + 1 },
              }),
            },
            SetDecision: {
              target: 'Action.Working',
              update: 'root',
              data: ({ event, root }) => ({
                target: { op: { kind: 'decision', slot: event.slot } },
                update: { ...root, mutationSeq: root.mutationSeq + 1 },
              }),
            },
          },
        },
        Working: {
          invoke: {
            src: 'mutateRole',
            input: ({ root, state }) => ({ agentId: root.agentId, op: state.op }),
            onDone: {
              target: 'Action.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: { ...root, roles: output, mutationSeq: root.mutationSeq + 1 },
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
