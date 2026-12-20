import { Api, ApiError } from '@blob-1/client/api'
import { ChatImage, ChatMessage, ChatPage } from '@blob-1/contracts'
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

const fields = {
  text: Schema.String,
  files: Schema.Array(Schema.instanceOf(File)),
  quoteId: Schema.optional(Schema.Int),
}
const draft = Schema.Struct(fields)
const decodeImage = Schema.decodeUnknownEffect(ChatImage)
const upload = Effect.fn('WebChat.upload')(function* (file: File) {
  const name = yield* Effect.tryPromise({
    try: async signal => {
      const response = await fetch('/api/images', { method: 'POST', body: file, signal })
      if (!response.ok) throw new ApiError({ message: 'Image upload failed' })
      return response.text()
    },
    catch: () => new ApiError({ message: 'Could not upload ' + file.name }),
  })
  return yield* decodeImage(name)
})
const sendChat = Effect.fn('WebChat.send')(function* ({ text, files, quoteId }: typeof draft.Type) {
  const api = yield* Api
  const images = [...new Set(yield* Effect.forEach(files, upload, { concurrency: 2 }))]
  const request = quoteId === undefined ? { text, images } : { text, images, quoteId }
  yield* api.request('chat.send', request)
  return yield* api.request('chat.history', { limit: 60 })
})

/** A placeholder for a text message the server hasn't confirmed yet; negative ids never collide with real ones. */
const pendingMessage = (seq: number, text: string): ChatMessage => ({
  id: -(seq + 1),
  bot: false,
  text,
  createdAt: Math.floor(Date.now() / 1000),
})

export const WebChatInput = ChatPage
export type WebChatInput = typeof WebChatInput.Type

const taskCount = (page: ChatPage): number => page.workingTasks ?? (page.working ? 1 : 0)

export const WebChatStates = Machine.state({
  type: 'parallel',
  fields: {
    messages: Schema.Array(ChatMessage),
    hasMore: Schema.Boolean,
    lastReadId: Schema.Finite,
    working: Schema.Boolean,
    workingTasks: Schema.Finite,
    typingUntil: Schema.NullOr(Schema.Finite),
    typingThreadId: Schema.NullOr(Schema.Int),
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
        Sending: { fields },
      },
    },
  },
})

export const WebChatEvents = Machine.events({
  Refresh: {},
  LoadOlder: {},
  Send: fields,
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
    lastReadId: input.lastReadId ?? 0,
    working: input.working,
    workingTasks: taskCount(input),
    typingUntil: input.typingUntil,
    typingThreadId: input.typingThreadId ?? null,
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
                        lastReadId: output.lastReadId ?? root.lastReadId,
                        working: output.working,
                        workingTasks: taskCount(output),
                        typingUntil: output.typingUntil,
                        typingThreadId: output.typingThreadId ?? null,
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
                target: { text: event.text, files: event.files, quoteId: event.quoteId },
                update:
                  event.files.length > 0
                    ? { ...root, sendError: null }
                    : {
                        ...root,
                        messages: [...root.messages, pendingMessage(root.sentSeq, event.text)],
                        sentSeq: root.sentSeq + 1,
                        sendError: null,
                      },
              }),
            },
          },
        },
        Sending: {
          invoke: {
            src: 'sendChat',
            input: ({ state }) => ({
              text: state.text,
              files: state.files,
              quoteId: state.quoteId,
            }),
            onDone: {
              target: 'Send.Idle',
              update: 'root',
              data: ({ root, state, output }) => ({
                target: undefined,
                update: {
                  ...root,
                  messages: output.messages,
                  hasMore: output.hasMore,
                  lastReadId: output.lastReadId ?? root.lastReadId,
                  working: output.working,
                  workingTasks: taskCount(output),
                  typingUntil: output.typingUntil,
                  typingThreadId: output.typingThreadId ?? null,
                  sentSeq: state.files.length > 0 ? root.sentSeq + 1 : root.sentSeq,
                  sendError: null,
                },
              }),
            },
            onFailure: {
              target: 'Send.Idle',
              update: 'root',
              data: ({ root, error }) => ({
                target: undefined,
                update: {
                  ...root,
                  messages: root.messages.filter(message => message.id >= 0),
                  sendError: error.message,
                },
              }),
            },
          },
        },
      },
    },
  },
})
