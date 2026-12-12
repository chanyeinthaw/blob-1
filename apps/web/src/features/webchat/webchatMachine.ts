import { Api } from '@blob-1/client/api'
import { ChatMessage, ChatPage } from '@blob-1/contracts'
import { Machine } from '@typeonce/effect-machine'
import { Effect, Schema } from 'effect'

import { Notify } from '~/lib/notify'

const fetchLatest = Effect.gen(function* () {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api
    .request('chat.history', { limit: 60 })
    .pipe(Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))))
})

const fetchOlder = Effect.fn('WebChat.loadOlder')(function* (before: number) {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api
    .request('chat.history', { before, limit: 60 })
    .pipe(Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))))
})

const sendChat = Effect.fn('WebChat.send')(function* (text: string) {
  const api = yield* Api
  yield* api.request('chat.send', { text })
  return yield* api.request('chat.history', { limit: 60 })
})

export const WebChatInput = ChatPage
export type WebChatInput = typeof WebChatInput.Type

export const WebChatStates = Machine.state({
  type: 'parallel',
  fields: {
    messages: Schema.Array(ChatMessage),
    hasMore: Schema.Boolean,
    working: Schema.Boolean,
    typingUntil: Schema.NullOr(Schema.Finite),
    sentSeq: Schema.Finite,
    sendError: Schema.NullOr(Schema.String),
  },
  states: {
    Sync: {
      states: {
        Idle: {},
        Refreshing: {},
      },
    },
    Older: {
      states: {
        Idle: {},
        Loading: { fields: { before: Schema.Finite } },
      },
    },
    Send: {
      states: {
        Idle: {},
        Sending: { fields: { text: Schema.String } },
      },
    },
  },
})

export const WebChatEvents = Machine.events({
  Refresh: {},
  LoadOlder: {},
  Send: { text: Schema.String },
  ClearSendError: {},
})

/** Manages Web Chat message history, pagination, and message sending across tab switches. */
export const WebChatMachine = Machine.make({
  id: 'WebChat',
  root: WebChatStates,
  events: WebChatEvents,
  input: WebChatInput,
  effects: { fetchLatest, fetchOlder, sendChat },
}).handle({
  root: ({ input }) => ({
    messages: input.messages,
    hasMore: input.hasMore,
    working: input.working,
    typingUntil: input.typingUntil,
    sentSeq: 0,
    sendError: null,
  }),
  on: {
    ClearSendError: {
      update: 'root',
      data: ({ root }) => ({ ...root, sendError: null }),
    },
  },
  states: {
    Sync: {
      initial: { target: 'Sync.Idle' },
      states: {
        Idle: { on: { Refresh: { target: 'Sync.Refreshing' } } },
        Refreshing: {
          invoke: {
            src: 'fetchLatest',
            onDone: {
              target: 'Sync.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update:
                  output === null
                    ? root
                    : {
                        ...root,
                        messages: output.messages,
                        hasMore: output.hasMore,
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
              target: 'Older.Loading',
              data: ({ root }) => ({ before: root.messages[0]?.id ?? 0 }),
            },
          },
        },
        Loading: {
          invoke: {
            src: 'fetchOlder',
            input: ({ state }) => state.before,
            onDone: {
              target: 'Older.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update:
                  output === null
                    ? root
                    : {
                        ...root,
                        messages: [...output.messages, ...root.messages],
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
              target: 'Send.Sending',
              update: 'root',
              data: ({ root, event }) => ({
                target: { text: event.text },
                update: { ...root, sendError: null },
              }),
            },
          },
        },
        Sending: {
          invoke: {
            src: 'sendChat',
            input: ({ state }) => state.text,
            onDone: {
              target: 'Send.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: {
                  ...root,
                  messages: output.messages,
                  hasMore: output.hasMore,
                  working: output.working,
                  typingUntil: output.typingUntil,
                  sentSeq: root.sentSeq + 1,
                  sendError: null,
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
