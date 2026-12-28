import { Api } from '@blob-1/client/api'
import { Effect, Queue, Schema, Stream } from 'effect'
import { HttpClient } from 'effect/http'
import { Command, UiSchema } from 'effect/ui'

import { uploadFile } from '~/features/files/upload'
import {
  ChatHistoryQuery,
  ChatThreadQuery,
  ChatUnreadQuery,
  InboxFollowUpsQuery,
  InboxItemQuery,
  InboxListQuery,
} from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'

import { Attached } from './attached'

export const SendEvent = UiSchema.TaggedEnum({
  Uploaded: { key: Schema.String, at: Schema.Finite },
  Sent: { keys: Schema.Array(Schema.String) },
  Failed: { error: Schema.String },
})
export type SendEvent = typeof SendEvent.Type

/** Uploads what is not on the server yet, then sends the message. */
export class SendMessage extends Command.Service<SendMessage>()('webchat/SendMessage', {
  args: {
    text: Schema.String,
    files: Schema.Array(Attached),
    threadId: Schema.optional(Schema.Int),
    quoteId: Schema.optional(Schema.Int),
  },
  success: SendEvent,
  stream: true,
  invalidates: ({ threadId, quoteId }) => [
    ChatHistoryQuery,
    ChatUnreadQuery,
    ...(threadId === undefined ? [] : [ChatThreadQuery.entry({ threadId, limit: 60 })]),
    ...(quoteId === undefined ? [] : [InboxListQuery, InboxItemQuery, InboxFollowUpsQuery]),
  ],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const http = yield* HttpClient.HttpClient
      return ({ text, files, threadId, quoteId }) =>
        Stream.callback<SendEvent>(
          Effect.fnUntraced(
            function* (queue) {
              const ids = yield* Effect.forEach(
                files,
                ({ key, file, id }) =>
                  file === null
                    ? Effect.succeed(id ?? '')
                    : uploadFile(file, at =>
                        Queue.offer(queue, SendEvent.Uploaded({ key, at })).pipe(Effect.asVoid),
                      ).pipe(Effect.map(done => done.id)),
                { concurrency: 2 },
              )
              yield* api.request('chat.send', { text, files: [...new Set(ids)], threadId, quoteId })
              yield* Queue.offer(queue, SendEvent.Sent({ keys: files.map(item => item.key) }))
            },
            (send, queue) =>
              send.pipe(
                Effect.provideService(HttpClient.HttpClient, http),
                Effect.catch(err =>
                  Queue.offer(queue, SendEvent.Failed({ error: formatApiError(err) })),
                ),
                Effect.andThen(Queue.end(queue)),
              ),
          ),
        )
    }),
  )
}
