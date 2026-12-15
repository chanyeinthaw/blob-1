import { Api } from '@blob-1/client/api'
import { BotSkill, BotSkillMode, SkillsPayload } from '@blob-1/contracts'
import { Machine } from '@typeonce/effect-machine'
import { Effect, Schema } from 'effect'

import { Notify } from '~/lib/notify'

const SkillAction = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('setMode'), name: Schema.String, mode: BotSkillMode }),
  Schema.Struct({ kind: Schema.Literal('adopt'), name: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('remove'), name: Schema.String }),
])
type SkillAction = typeof SkillAction.Type

const fetchSkills = Effect.gen(function* () {
  const api = yield* Api
  return yield* api.request('skills.list', {}).pipe(Effect.orElseSucceed(() => null))
})

const runSkillAction = Effect.fn('Skills.action')(function* (action: SkillAction) {
  const api = yield* Api
  const notify = yield* Notify
  const write = (() => {
    switch (action.kind) {
      case 'setMode':
        return api
          .request('skills.setMode', { name: action.name, mode: action.mode })
          .pipe(Effect.asVoid)
      case 'adopt':
        return api.request('skills.adopt', { name: action.name }).pipe(
          Effect.tap(() => notify.success(`Adopted ${action.name}`)),
          Effect.asVoid,
        )
      case 'remove':
        return api.request('skills.remove', { name: action.name }).pipe(Effect.asVoid)
    }
  })()
  return yield* write.pipe(
    Effect.andThen(() => api.request('skills.list', {})),
    Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))),
  )
})

export const SkillsInput = SkillsPayload
export type SkillsInput = typeof SkillsInput.Type

export const SkillsStates = Machine.state({
  type: 'parallel',
  fields: {
    skills: Schema.Array(BotSkill),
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
        Working: { fields: { action: SkillAction } },
      },
    },
  },
})

export const SkillsEvents = Machine.events({
  Refresh: {},
  SetMode: { name: Schema.String, mode: BotSkillMode },
  Adopt: { name: Schema.String },
  Remove: { name: Schema.String },
})

/** Manages skill listing, chat/task mode toggles, adoption, and removal. */
export const SkillsMachine = Machine.make({
  id: 'Skills',
  root: SkillsStates,
  events: SkillsEvents,
  input: SkillsInput,
  effects: { fetchSkills, runSkillAction },
}).handle({
  root: ({ input }) => ({ skills: input.skills }),
  states: {
    Sync: {
      initial: { target: 'Sync.Idle' },
      states: {
        Idle: { on: { Refresh: { target: 'Sync.Refreshing' } } },
        Refreshing: {
          invoke: {
            src: 'fetchSkills',
            onDone: {
              target: 'Sync.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: output === null ? root : { skills: output.skills },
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
            SetMode: {
              target: 'Action.Working',
              data: ({ event }) => ({
                action: { kind: 'setMode', name: event.name, mode: event.mode },
              }),
            },
            Adopt: {
              target: 'Action.Working',
              data: ({ event }) => ({
                action: { kind: 'adopt', name: event.name },
              }),
            },
            Remove: {
              target: 'Action.Working',
              data: ({ event }) => ({
                action: { kind: 'remove', name: event.name },
              }),
            },
          },
        },
        Working: {
          invoke: {
            src: 'runSkillAction',
            input: ({ state }) => state.action,
            onDone: {
              target: 'Action.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: output === null ? root : { skills: output.skills },
              }),
            },
          },
        },
      },
    },
  },
})
