import { ChatMessage, ChatPage } from '@blob-1/contracts'

import { Api } from '~/lib/client/api.ts'
import { Machine } from '@typeonce/effect-machine'
import { Effect, Schema } from 'effect'

import { Notify } from '~/lib/notify'

const applyNewest = <
  T extends { readonly messages: ReadonlyArray<ChatMessage>; readonly hasMore: boolean },
>(
  root: T,
  page: ChatPage,
) => {
  const tail = root.messages.at(-1)?.id
  const head = page.messages[0]?.id
  return tail !== undefined && head !== undefined && head > tail + 1
    ? { ...root, messages: page.messages, hasMore: page.hasMore }
    : { ...root, messages: merge(root.messages, page.messages) }
}

const merge = (current: ReadonlyArray<ChatMessage>, incoming: ReadonlyArray<ChatMessage>) => {
  const byId = new Map(current.map(message => [message.id, message]))
  for (const message of incoming) byId.set(message.id, message)
  return [...byId.values()].toSorted((a, b) => a.id - b.id)
}

const refreshChat = Effect.fn('WebChat.refresh')(function* (agentId: string) {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api
    .request('chat.history', { agentId, before: null })
    .pipe(Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))))
})

const loadOlder = Effect.fn('WebChat.loadOlder')(function* (input: {
  readonly agentId: string
  readonly before: number
}) {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api
    .request('chat.history', { agentId: input.agentId, before: input.before })
    .pipe(Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))))
})

const sendMessage = Effect.fn('WebChat.send')(function* (input: {
  readonly agentId: string
  readonly text: string
}) {
  const api = yield* Api
  return yield* api.request('chat.send', { agentId: input.agentId, text: input.text })
})

export const WebChatInput = Schema.Struct({ agentId: Schema.String, page: ChatPage })
export type WebChatInput = typeof WebChatInput.Type

const WebChatStates = Machine.state({
  type: 'parallel',
  fields: {
    agentId: Schema.String,
    messages: Schema.Array(ChatMessage),
    hasMore: Schema.Boolean,
    working: Schema.Boolean,
    typingUntil: Schema.NullOr(Schema.Finite),
    refreshQueued: Schema.Boolean,
    sentSeq: Schema.Finite,
    sendError: Schema.NullOr(Schema.String),
  },
  states: {
    Sync: { states: { Idle: {}, Working: {} } },
    Older: { states: { Idle: {}, Working: { fields: { before: Schema.Finite } } } },
    Send: { states: { Idle: {}, Working: { fields: { text: Schema.String } } } },
  },
})

export const WebChatEvents = Machine.events({
  Refresh: {},
  LoadOlder: {},
  Send: { text: Schema.String },
  ClearSendError: {},
})

export const WebChatMachine = Machine.make({
  id: 'WebChat',
  root: WebChatStates,
  events: WebChatEvents,
  input: WebChatInput,
  effects: { refreshChat, loadOlder, sendMessage },
}).handle({
  root: ({ input }) => ({
    agentId: input.agentId,
    messages: input.page.messages,
    hasMore: input.page.hasMore,
    working: input.page.working,
    typingUntil: input.page.typingUntil,
    refreshQueued: false,
    sentSeq: 0,
    sendError: null,
  }),
  on: {
    Refresh: {
      update: 'root',
      data: ({ root }) => ({ ...root, refreshQueued: true }),
    },
    ClearSendError: {
      update: 'root',
      data: ({ root }) => ({ ...root, sendError: null }),
    },
  },
  states: {
    Sync: {
      initial: { target: 'Sync.Idle' },
      states: {
        Idle: {
          always: {
            guard: ({ root }) => root.refreshQueued,
            target: 'Sync.Working',
            update: 'root',
            data: ({ root }) => ({ target: undefined, update: { ...root, refreshQueued: false } }),
          },
        },
        Working: {
          invoke: {
            src: 'refreshChat',
            input: ({ root }) => root.agentId,
            onDone: {
              target: 'Sync.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update:
                  output === null
                    ? root
                    : {
                        ...applyNewest(root, output),
                        working: output.working,
                        typingUntil: output.typingUntil,
                      },
              }),
            },
          },
        },
      },
    },
    Older: {
      initial: { target: 'Older.Idle' },
      states: {
        Idle: {
          on: {
            LoadOlder: {
              guard: ({ root }) => root.hasMore && root.messages.length > 0,
              target: 'Older.Working',
              data: ({ root }) => ({ before: root.messages[0]?.id ?? 0 }),
            },
          },
        },
        Working: {
          invoke: {
            src: 'loadOlder',
            input: ({ root, state }) => ({ agentId: root.agentId, before: state.before }),
            onDone: {
              target: 'Older.Idle',
              update: 'root',
              data: ({ root, state, output }) => ({
                target: undefined,
                update:
                  output === null || root.messages[0]?.id !== state.before
                    ? root
                    : {
                        ...root,
                        messages: merge(root.messages, output.messages),
                        hasMore: output.hasMore,
                      },
              }),
            },
          },
        },
      },
    },
    Send: {
      initial: { target: 'Send.Idle' },
      states: {
        Idle: {
          on: {
            Send: {
              target: 'Send.Working',
              update: 'root',
              data: ({ root, event }) => ({
                target: { text: event.text },
                update: { ...root, sendError: null },
              }),
            },
          },
        },
        Working: {
          invoke: {
            src: 'sendMessage',
            input: ({ root, state }) => ({ agentId: root.agentId, text: state.text }),
            onDone: {
              target: 'Send.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: {
                  ...applyNewest(root, output),
                  working: output.working,
                  typingUntil: output.typingUntil,
                  sentSeq: root.sentSeq + 1,
                },
              }),
            },
            onFailure: {
              target: 'Send.Idle',
              update: 'root',
              data: ({ root, error }) => ({
                target: undefined,
                update: { ...root, sendError: error.message },
              }),
            },
          },
        },
      },
    },
  },
})
