import { Api, ApiError } from '@blob-1/client/api'
import { ChatImage, ChatMessage, ThreadPage } from '@blob-1/contracts'
import { Machine } from '@typeonce/effect-machine'
import { Effect, Schema } from 'effect'

import { Notify } from '~/lib/notify'

const fetchLatest = Effect.fn('Thread.fetchLatest')(function* (threadId: number) {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api
    .request('chat.thread', { threadId, limit: 60 })
    .pipe(Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))))
})

const fetchOlder = Effect.fn('Thread.loadOlder')(function* ({
  threadId,
  before,
}: {
  readonly threadId: number
  readonly before: number
}) {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api
    .request('chat.thread', { threadId, before, limit: 60 })
    .pipe(Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))))
})

const fields = {
  text: Schema.String,
  files: Schema.Array(Schema.instanceOf(File)),
  quoteId: Schema.optional(Schema.Int),
}
const sendFields = { ...fields, threadId: Schema.Int }
const sendPayload = Schema.Struct(sendFields)
const decodeImage = Schema.decodeUnknownEffect(ChatImage)

const upload = Effect.fn('Thread.upload')(function* (file: File) {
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

const sendReply = Effect.fn('Thread.send')(function* ({
  threadId,
  text,
  files,
  quoteId,
}: typeof sendPayload.Type) {
  const api = yield* Api
  const images = [...new Set(yield* Effect.forEach(files, upload, { concurrency: 2 }))]
  const request =
    quoteId === undefined ? { text, images, threadId } : { text, images, threadId, quoteId }
  yield* api.request('chat.send', request)
  return yield* api.request('chat.thread', { threadId, limit: 60 })
})

/** A placeholder for a reply the server hasn't confirmed yet; negative ids never collide with real ones. */
const pendingMessage = (seq: number, text: string, threadId: number): ChatMessage => ({
  id: -(seq + 1),
  bot: false,
  text,
  threadId,
  createdAt: Math.floor(Date.now() / 1000),
})

export const ThreadInput = Schema.Struct({
  threadId: Schema.Int,
  page: ThreadPage,
})
export type ThreadInput = typeof ThreadInput.Type

const taskCount = (page: ThreadPage): number => page.workingTasks ?? (page.working ? 1 : 0)

export const ThreadStates = Machine.state({
  type: 'parallel',
  fields: {
    threadId: Schema.Int,
    starter: ChatMessage,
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

export const ThreadEvents = Machine.events({
  Refresh: {},
  LoadOlder: {},
  Send: fields,
  ClearSendError: {},
})

/** Manages a single Web Chat reply thread's history, pagination, and reply sending. */
export const ThreadMachine = Machine.make({
  id: 'Thread',
  root: ThreadStates,
  events: ThreadEvents,
  input: ThreadInput,
  effects: { fetchLatest, fetchOlder, sendReply },
}).handle({
  root: ({ input }) => ({
    threadId: input.page.starter.id,
    starter: input.page.starter,
    messages: input.page.messages,
    hasMore: input.page.hasMore,
    lastReadId: input.page.lastReadId ?? 0,
    working: input.page.working,
    workingTasks: taskCount(input.page),
    typingUntil: input.page.typingUntil,
    typingThreadId: input.page.typingThreadId ?? null,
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
            input: ({ root }) => root.threadId,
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
                        starter: output.starter,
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
            input: ({ root, state }) => ({ threadId: root.threadId, before: state.before }),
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
                        messages: [
                          ...root.messages,
                          pendingMessage(root.sentSeq, event.text, root.threadId),
                        ],
                        sentSeq: root.sentSeq + 1,
                        sendError: null,
                      },
              }),
            },
          },
        },
        Sending: {
          invoke: {
            src: 'sendReply',
            input: ({ root, state }) => ({
              threadId: root.threadId,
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
                  starter: output.starter,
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
