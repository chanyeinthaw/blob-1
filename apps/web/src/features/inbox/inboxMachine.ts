import { Api } from '@blob-1/client/api'
import { InboxItem, InboxPage } from '@blob-1/contracts'
import { Machine } from '@typeonce/effect-machine'
import { Effect, Schema } from 'effect'

import { Notify } from '~/lib/notify'

const fetchLatest = Effect.gen(function* () {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api
    .request('inbox.list', { limit: 50 })
    .pipe(Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))))
})

const fetchOlder = Effect.fn('Inbox.loadOlder')(function* (before: number) {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api
    .request('inbox.list', { before, limit: 50 })
    .pipe(Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))))
})

const markAllReadEffect = Effect.gen(function* () {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api
    .request('inbox.readAll', {})
    .pipe(Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))))
})

const replyFields = { quoteId: Schema.Int, text: Schema.String }
const replyPayload = Schema.Struct(replyFields)

const sendFollowUp = Effect.fn('Inbox.followUp')(function* ({
  quoteId,
  text,
}: typeof replyPayload.Type) {
  const api = yield* Api
  yield* api.request('chat.send', { text, quoteId })
  return yield* api.request('inbox.list', { limit: 50 })
})

/** Merges a fresh head page with already-loaded older notify items so pagination isn't lost on refresh. */
function mergeLatest(current: readonly InboxItem[], incoming: InboxPage) {
  const incomingIds = new Set(incoming.items.map(item => item.id))
  const oldestNotifyId = incoming.items.findLast(item => item.kind === 'notify')?.id
  if (oldestNotifyId === undefined) return { items: incoming.items, hasMore: incoming.hasMore }
  const tail = current.filter(
    item => item.kind === 'notify' && item.id < oldestNotifyId && !incomingIds.has(item.id),
  )
  return {
    items: [...incoming.items, ...tail],
    hasMore: tail.length > 0 ? true : incoming.hasMore,
  }
}

/** Optimistically removes a done item from the open Inbox list and decrements unreadCount. */
function removeDone(items: readonly InboxItem[], unreadCount: number, id: number) {
  const next = items.filter(item => item.id !== id)
  const removed = next.length !== items.length
  return {
    items: next,
    unreadCount: removed ? Math.max(0, unreadCount - 1) : unreadCount,
  }
}

export const InboxInput = InboxPage
export type InboxInput = typeof InboxInput.Type

export const InboxStates = Machine.state({
  type: 'parallel',
  fields: {
    items: Schema.Array(InboxItem),
    hasMore: Schema.Boolean,
    unreadCount: Schema.Finite,
    sentSeq: Schema.Finite,
    lastRepliedId: Schema.NullOr(Schema.Int),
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
    Read: {
      states: {
        Idle: {},
        MarkingAll: {},
      },
    },
    Reply: {
      states: {
        Idle: {},
        Sending: { fields: replyFields },
      },
    },
  },
})

export const InboxEvents = Machine.events({
  Refresh: {},
  LoadOlder: {},
  MarkRead: { id: Schema.Int },
  MarkAllRead: {},
  FollowUp: replyFields,
  ClearSendError: {},
})

/** Manages Inbox list pagination, read state, and quoted chat follow-ups. */
export const InboxMachine = Machine.make({
  id: 'Inbox',
  root: InboxStates,
  events: InboxEvents,
  input: InboxInput,
  effects: { fetchLatest, fetchOlder, markAllReadEffect, sendFollowUp },
}).handle({
  root: ({ input }) => ({
    items: input.items,
    hasMore: input.hasMore,
    unreadCount: input.unreadCount,
    sentSeq: 0,
    lastRepliedId: null,
    sendError: null,
  }),
  on: {
    MarkRead: {
      update: 'root',
      data: ({ root, event }) => ({
        ...root,
        ...removeDone(root.items, root.unreadCount, event.id),
      }),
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
        Idle: { on: { Refresh: { target: 'Sync.Refreshing' } } },
        Refreshing: {
          invoke: {
            src: 'fetchLatest',
            onDone: {
              target: 'Sync.Idle',
              update: 'root',
              data: ({ root, output }) => {
                if (output === null) return { target: undefined, update: root }
                const merged = mergeLatest(root.items, output)
                return {
                  target: undefined,
                  update: {
                    ...root,
                    items: merged.items,
                    hasMore: merged.hasMore,
                    unreadCount: output.unreadCount,
                  },
                }
              },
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
              guard: ({ root }) => root.hasMore && root.items.length > 0,
              target: 'Older.Loading',
              data: ({ root }) => ({ before: root.items.at(-1)?.id ?? 0 }),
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
                        items: [...root.items, ...output.items],
                        hasMore: output.hasMore,
                        unreadCount: output.unreadCount,
                      },
              }),
            },
          },
        },
      },
    },
    Read: {
      initial: { target: 'Read.Idle' },
      states: {
        Idle: {
          on: {
            MarkAllRead: {
              guard: ({ root }) => root.unreadCount > 0 || root.items.length > 0,
              target: 'Read.MarkingAll',
              update: 'root',
              data: ({ root }) => ({
                target: undefined,
                update: {
                  ...root,
                  items: [],
                  hasMore: false,
                  unreadCount: 0,
                },
              }),
            },
          },
        },
        MarkingAll: {
          invoke: {
            src: 'markAllReadEffect',
            onDone: { target: 'Read.Idle' },
          },
        },
      },
    },
    Reply: {
      initial: { target: 'Reply.Idle' },
      states: {
        Idle: {
          on: {
            FollowUp: {
              target: 'Reply.Sending',
              update: 'root',
              data: ({ root, event }) => ({
                target: { quoteId: event.quoteId, text: event.text },
                update: { ...root, sendError: null },
              }),
            },
          },
        },
        Sending: {
          invoke: {
            src: 'sendFollowUp',
            input: ({ state }) => ({ quoteId: state.quoteId, text: state.text }),
            onDone: {
              target: 'Reply.Idle',
              update: 'root',
              data: ({ root, state, output }) => {
                const merged = mergeLatest(root.items, output)
                return {
                  target: undefined,
                  update: {
                    ...root,
                    items: merged.items,
                    hasMore: merged.hasMore,
                    unreadCount: output.unreadCount,
                    sentSeq: root.sentSeq + 1,
                    lastRepliedId: state.quoteId,
                    sendError: null,
                  },
                }
              },
            },
            onFailure: {
              target: 'Reply.Idle',
              update: 'root',
              data: ({ root, error }) => ({
                target: undefined,
                update: {
                  ...root,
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
