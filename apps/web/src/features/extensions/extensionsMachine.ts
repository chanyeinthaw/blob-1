import { Api } from '@blob-1/client/api'
import { ExtensionItem, ExtensionKind, ExtensionsPayload } from '@blob-1/contracts'
import { Machine } from '@typeonce/effect-machine'
import { Effect, Schema } from 'effect'

import { Notify } from '~/lib/notify'

const ExtensionRegisterDraft = Schema.Struct({
  id: Schema.String,
  kind: ExtensionKind,
  command: Schema.optional(Schema.String),
  args: Schema.optional(Schema.Array(Schema.String)),
  cwd: Schema.optional(Schema.String),
  httpEnabled: Schema.Boolean,
  allowedSecrets: Schema.Array(Schema.String),
})
type ExtensionRegisterDraft = typeof ExtensionRegisterDraft.Type

const ExtensionAction = Schema.Union([
  Schema.Struct({
    kind: Schema.Literals(['start', 'stop', 'restart', 'remove']),
    id: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal('setHttp'), id: Schema.String, enabled: Schema.Boolean }),
  Schema.Struct({ kind: Schema.Literal('rotateToken'), id: Schema.String }),
])
type ExtensionAction = typeof ExtensionAction.Type

const MintedToken = Schema.Struct({
  id: Schema.String,
  token: Schema.String,
})

const fetchExtensions = Effect.gen(function* () {
  const api = yield* Api
  return yield* api.request('extensions.list', {}).pipe(Effect.orElseSucceed(() => null))
})

const registerExtension = Effect.fn('Extensions.register')(function* (
  draft: ExtensionRegisterDraft,
) {
  const api = yield* Api
  const notify = yield* Notify
  const reply = yield* api.request('extensions.register', { ...draft, autoRestart: true })
  yield* notify.success(`Registered extension ${reply.id}`)
  const list = yield* api.request('extensions.list', {})
  return {
    extensions: list.extensions,
    minted: reply.token ? { id: reply.id, token: reply.token } : null,
  }
})

interface ExtensionActionOutcome {
  readonly extensions: ReadonlyArray<ExtensionItem> | null
  readonly minted: { readonly id: string; readonly token: string } | null
}

const runExtensionAction = Effect.fn('Extensions.action')(function* (
  action: ExtensionAction,
): Effect.fn.Return<ExtensionActionOutcome | null, never, Api | Notify> {
  const api = yield* Api
  const notify = yield* Notify
  if (action.kind === 'rotateToken') {
    return yield* api.request('extensions.rotateToken', { id: action.id }).pipe(
      Effect.map((res): ExtensionActionOutcome => ({
        extensions: null,
        minted: { id: action.id, token: res.token },
      })),
      Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))),
    )
  }
  const write = (() => {
    switch (action.kind) {
      case 'start':
        return api.request('extensions.start', { id: action.id })
      case 'stop':
        return api.request('extensions.stop', { id: action.id })
      case 'restart':
        return api.request('extensions.restart', { id: action.id })
      case 'remove':
        return api.request('extensions.remove', { id: action.id })
      case 'setHttp':
        return api.request('extensions.setHttp', { id: action.id, enabled: action.enabled })
    }
  })()
  return yield* write.pipe(
    Effect.flatMap(() => api.request('extensions.list', {})),
    Effect.map((list): ExtensionActionOutcome => ({ extensions: list.extensions, minted: null })),
    Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))),
  )
})

const saveExtensionSecrets = Effect.fn('Extensions.setSecrets')(function* (args: {
  readonly id: string
  readonly secrets: ReadonlyArray<string>
}) {
  const api = yield* Api
  const notify = yield* Notify
  yield* api.request('extensions.setSecrets', args)
  yield* notify.success('Allowed secrets updated')
  return yield* api.request('extensions.list', {})
})

export const ExtensionsInput = ExtensionsPayload
export type ExtensionsInput = typeof ExtensionsInput.Type

export const ExtensionsStates = Machine.state({
  type: 'parallel',
  fields: {
    extensions: Schema.Array(ExtensionItem),
    mintedToken: Schema.NullOr(MintedToken),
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
        Working: { fields: { action: ExtensionAction } },
      },
    },
    Add: {
      states: {
        Closed: {},
        Open: { fields: { error: Schema.NullOr(Schema.String) } },
        Submitting: { fields: { draft: ExtensionRegisterDraft } },
      },
    },
    SecretsDialog: {
      states: {
        Closed: {},
        Open: { fields: { extension: ExtensionItem, error: Schema.NullOr(Schema.String) } },
        Submitting: { fields: { extension: ExtensionItem, secrets: Schema.Array(Schema.String) } },
      },
    },
  },
})

export const ExtensionsEvents = Machine.events({
  Refresh: {},
  DismissToken: {},
  OpenAdd: {},
  CloseAdd: {},
  SubmitAdd: { draft: ExtensionRegisterDraft },
  Start: { id: Schema.String },
  Stop: { id: Schema.String },
  Restart: { id: Schema.String },
  Remove: { id: Schema.String },
  SetHttp: { id: Schema.String, enabled: Schema.Boolean },
  RotateToken: { id: Schema.String },
  OpenSecrets: { extension: ExtensionItem },
  CloseSecrets: {},
  SubmitSecrets: { secrets: Schema.Array(Schema.String) },
})

/** Manages thread, local, and remote extensions, lifecycle controls, tokens, and allowed secrets. */
export const ExtensionsMachine = Machine.make({
  id: 'Extensions',
  root: ExtensionsStates,
  events: ExtensionsEvents,
  input: ExtensionsInput,
  effects: { fetchExtensions, registerExtension, runExtensionAction, saveExtensionSecrets },
}).handle({
  root: ({ input }) => ({
    extensions: input.extensions,
    mintedToken: null,
  }),
  on: {
    DismissToken: {
      update: 'root',
      data: ({ root }) => ({ ...root, mintedToken: null }),
    },
  },
  states: {
    Sync: {
      initial: { target: 'Sync.Idle' },
      states: {
        Idle: { on: { Refresh: { target: 'Sync.Refreshing' } } },
        Refreshing: {
          invoke: {
            src: 'fetchExtensions',
            onDone: {
              target: 'Sync.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: output === null ? root : { ...root, extensions: output.extensions },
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
            Start: {
              target: 'Action.Working',
              data: ({ event }) => ({ action: { kind: 'start', id: event.id } }),
            },
            Stop: {
              target: 'Action.Working',
              data: ({ event }) => ({ action: { kind: 'stop', id: event.id } }),
            },
            Restart: {
              target: 'Action.Working',
              data: ({ event }) => ({ action: { kind: 'restart', id: event.id } }),
            },
            Remove: {
              target: 'Action.Working',
              data: ({ event }) => ({ action: { kind: 'remove', id: event.id } }),
            },
            SetHttp: {
              target: 'Action.Working',
              data: ({ event }) => ({
                action: { kind: 'setHttp', id: event.id, enabled: event.enabled },
              }),
            },
            RotateToken: {
              target: 'Action.Working',
              data: ({ event }) => ({ action: { kind: 'rotateToken', id: event.id } }),
            },
          },
        },
        Working: {
          invoke: {
            src: 'runExtensionAction',
            input: ({ state }) => state.action,
            onDone: {
              target: 'Action.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update:
                  output === null
                    ? root
                    : {
                        extensions: output.extensions ?? root.extensions,
                        mintedToken: output.minted ?? root.mintedToken,
                      },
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
            src: 'registerExtension',
            input: ({ state }) => state.draft,
            onDone: {
              target: 'Add.Closed',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: {
                  extensions: output.extensions,
                  mintedToken: output.minted ?? root.mintedToken,
                },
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
    SecretsDialog: {
      initial: { target: 'SecretsDialog.Closed' },
      states: {
        Closed: {
          on: {
            OpenSecrets: {
              target: 'SecretsDialog.Open',
              data: ({ event }) => ({ extension: event.extension, error: null }),
            },
          },
        },
        Open: {
          on: {
            CloseSecrets: { target: 'SecretsDialog.Closed' },
            SubmitSecrets: {
              target: 'SecretsDialog.Submitting',
              data: ({ state, event }) => ({ extension: state.extension, secrets: event.secrets }),
            },
          },
        },
        Submitting: {
          invoke: {
            src: 'saveExtensionSecrets',
            input: ({ state }) => ({ id: state.extension.id, secrets: state.secrets }),
            onDone: {
              target: 'SecretsDialog.Closed',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: { ...root, extensions: output.extensions },
              }),
            },
            onFailure: {
              target: 'SecretsDialog.Open',
              data: ({ state, error }) => ({ extension: state.extension, error: error.message }),
            },
          },
        },
      },
    },
  },
})
