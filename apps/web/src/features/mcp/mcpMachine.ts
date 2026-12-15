import { Api } from '@blob-1/client/api'
import { McpListPayload, McpServerStatus } from '@blob-1/contracts'
import { Machine } from '@typeonce/effect-machine'
import { Effect, Schema } from 'effect'

import { Notify } from '~/lib/notify'

const McpAddDraft = Schema.Struct({
  id: Schema.String,
  transport: Schema.Literals(['http', 'stdio']),
  url: Schema.optional(Schema.String),
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  command: Schema.optional(Schema.String),
  args: Schema.optional(Schema.Array(Schema.String)),
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
})
type McpAddDraft = typeof McpAddDraft.Type

const McpAction = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('setEnabled'), id: Schema.String, enabled: Schema.Boolean }),
  Schema.Struct({ kind: Schema.Literal('reconnect'), id: Schema.optional(Schema.String) }),
  Schema.Struct({ kind: Schema.Literal('logout'), id: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('remove'), id: Schema.String }),
])
type McpAction = typeof McpAction.Type

const fetchMcp = Effect.gen(function* () {
  const api = yield* Api
  return yield* api.request('mcp.list', {}).pipe(Effect.orElseSucceed(() => null))
})

const addMcpServer = Effect.fn('Mcp.add')(function* (draft: McpAddDraft) {
  const api = yield* Api
  const notify = yield* Notify
  yield* api.request('mcp.add', { ...draft, enabled: true })
  yield* notify.success(`Added MCP server ${draft.id}`)
  return yield* api.request('mcp.list', {})
})

const runMcpAction = Effect.fn('Mcp.action')(function* (action: McpAction) {
  const api = yield* Api
  const notify = yield* Notify
  const write = (() => {
    switch (action.kind) {
      case 'setEnabled':
        return api.request('mcp.setEnabled', { id: action.id, enabled: action.enabled })
      case 'reconnect':
        return api.request('mcp.reconnect', action.id ? { id: action.id } : {})
      case 'logout':
        return api.request('mcp.logout', { id: action.id })
      case 'remove':
        return api.request('mcp.remove', { id: action.id })
    }
  })()
  return yield* write.pipe(
    Effect.flatMap(() => api.request('mcp.list', {})),
    Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))),
  )
})

export const McpInput = McpListPayload
export type McpInput = typeof McpInput.Type

export const McpStates = Machine.state({
  type: 'parallel',
  fields: {
    servers: Schema.Array(McpServerStatus),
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
        Working: { fields: { action: McpAction } },
      },
    },
    Add: {
      states: {
        Closed: {},
        Open: { fields: { error: Schema.NullOr(Schema.String) } },
        Submitting: { fields: { draft: McpAddDraft } },
      },
    },
  },
})

export const McpEvents = Machine.events({
  Refresh: {},
  OpenAdd: {},
  CloseAdd: {},
  SubmitAdd: { draft: McpAddDraft },
  SetEnabled: { id: Schema.String, enabled: Schema.Boolean },
  Reconnect: { id: Schema.optional(Schema.String) },
  Logout: { id: Schema.String },
  Remove: { id: Schema.String },
})

/** Manages MCP server listing, creation, enable/disable, reconnect, and deletion. */
export const McpMachine = Machine.make({
  id: 'Mcp',
  root: McpStates,
  events: McpEvents,
  input: McpInput,
  effects: { fetchMcp, addMcpServer, runMcpAction },
}).handle({
  root: ({ input }) => ({ servers: input.servers }),
  states: {
    Sync: {
      initial: { target: 'Sync.Idle' },
      states: {
        Idle: { on: { Refresh: { target: 'Sync.Refreshing' } } },
        Refreshing: {
          invoke: {
            src: 'fetchMcp',
            onDone: {
              target: 'Sync.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: output === null ? root : { servers: output.servers },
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
              data: ({ event }) => ({
                action: { kind: 'setEnabled', id: event.id, enabled: event.enabled },
              }),
            },
            Reconnect: {
              target: 'Action.Working',
              data: ({ event }) => ({
                action: { kind: 'reconnect', id: event.id },
              }),
            },
            Logout: {
              target: 'Action.Working',
              data: ({ event }) => ({
                action: { kind: 'logout', id: event.id },
              }),
            },
            Remove: {
              target: 'Action.Working',
              data: ({ event }) => ({
                action: { kind: 'remove', id: event.id },
              }),
            },
          },
        },
        Working: {
          invoke: {
            src: 'runMcpAction',
            input: ({ state }) => state.action,
            onDone: {
              target: 'Action.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: output === null ? root : { servers: output.servers },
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
          on: { OpenAdd: { target: 'Add.Open', data: () => ({ error: null }) } },
        },
        Open: {
          on: {
            CloseAdd: { target: 'Add.Closed' },
            SubmitAdd: {
              target: 'Add.Submitting',
              data: ({ event }) => ({ draft: event.draft }),
            },
          },
        },
        Submitting: {
          invoke: {
            src: 'addMcpServer',
            input: ({ state }) => state.draft,
            onDone: {
              target: 'Add.Closed',
              update: 'root',
              data: ({ output }) => ({
                target: undefined,
                update: { servers: output.servers },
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
