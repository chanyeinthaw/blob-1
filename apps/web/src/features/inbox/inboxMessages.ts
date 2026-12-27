import { Api } from '@blob-1/client/api'
import { InboxPage as InboxPagePayload } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { HttpClient } from 'effect/http'
import { Command, UiSchema } from 'effect/ui'
import { uploadChatImage } from '~/features/webchat/ThreadPane'
import { ChatUnreadQuery, InboxFollowUpsQuery, InboxItemQuery, InboxListQuery } from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { InboxFilter } from '~/routes'

export const InboxMessage = UiSchema.TaggedEnum({
  OpenSettled: {},
  ArchiveSettled: {},
  LoadedOlder: { page: InboxPagePayload },
  LoadOlderFailed: {},
  RefreshRequested: {},
  ChangedFilter: { filter: InboxFilter },
  ToggledArchive: {},
  UpdatedQuery: { value: Schema.String },
  ClickedLoadOlder: {},
  MarkedDone: { id: Schema.Int },
  ReopenedItem: { id: Schema.Int },
  ClickedMarkAllDone: {},
  UpdatedFollowUp: { value: Schema.String },
  SubmittedFollowUp: {},
  AddedFollowUpFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  RemovedFollowUpFile: { index: Schema.Int },
  DraggingOverFollowUp: { active: Schema.Boolean },
  IgnoredComposer: {},
  FollowUpSent: { quoteId: Schema.Int },
  FollowUpFailed: { error: Schema.String },
  ClosedDetail: {},
  OpenedThreadInChat: { id: Schema.Int },
  RetryRemote: { id: Schema.Int },
  SelectedIdChanged: {},
})

export class FetchInboxOlder extends Command.Service<FetchInboxOlder>()('inbox/FetchOlder', {
  args: { before: Schema.Int },
  success: InboxMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ before }) =>
        api.request('inbox.list', { before, limit: 50 }).pipe(
          Effect.match({
            onSuccess: page => InboxMessage.LoadedOlder({ page }),
            onFailure: () => InboxMessage.LoadOlderFailed(),
          }),
        )
    }),
  )
}

export class MarkInboxSeen extends Command.Service<MarkInboxSeen>()('inbox/MarkSeen', {
  args: { id: Schema.Int, unread: Schema.Boolean },
  invalidates: () => [InboxListQuery, InboxItemQuery, ChatUnreadQuery],
  optimistic: ({ id, unread }) => [
    InboxListQuery.patchAll(page => ({
      ...page,
      items: page.items.map(item =>
        item.id === id ? { ...item, readAt: item.readAt ?? item.createdAt, unreadCount: 0 } : item,
      ),
      unreadCount: Math.max(0, page.unreadCount - (unread ? 1 : 0)),
    })),
    ChatUnreadQuery.patch({}, summary => ({
      ...summary,
      inboxUnread: Math.max(0, summary.inboxUnread - (unread ? 1 : 0)),
    })),
  ],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id }) => api.request('inbox.seen', { id }).pipe(Effect.ignore)
    }),
  )
}

export class MarkInboxRead extends Command.Service<MarkInboxRead>()('inbox/MarkRead', {
  args: { id: Schema.Int },
  invalidates: () => [InboxListQuery, InboxItemQuery, ChatUnreadQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id }) => api.request('inbox.read', { id }).pipe(Effect.ignore)
    }),
  )
}

export class MarkAllInboxRead extends Command.Service<MarkAllInboxRead>()('inbox/MarkAllRead', {
  invalidates: () => [InboxListQuery, InboxItemQuery, ChatUnreadQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return () => api.request('inbox.readAll', {}).pipe(Effect.ignore)
    }),
  )
}

export class ReopenInboxItem extends Command.Service<ReopenInboxItem>()('inbox/Reopen', {
  args: { id: Schema.Int },
  invalidates: () => [InboxListQuery, InboxItemQuery, ChatUnreadQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id }) => api.request('inbox.reopen', { id }).pipe(Effect.ignore)
    }),
  )
}

export class SendInboxFollowUp extends Command.Service<SendInboxFollowUp>()('inbox/SendFollowUp', {
  args: {
    quoteId: Schema.Int,
    text: Schema.String,
    files: Schema.Array(Schema.instanceOf(File)),
  },
  success: InboxMessage,
  invalidates: () => [InboxListQuery, InboxItemQuery, InboxFollowUpsQuery, ChatUnreadQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const http = yield* HttpClient.HttpClient
      return ({ quoteId, text, files }) =>
        Effect.gen(function* () {
          const images = yield* Effect.forEach(files, uploadChatImage, { concurrency: 2 }).pipe(
            Effect.provideService(HttpClient.HttpClient, http),
          )
          yield* api.request('chat.send', { text, images: [...new Set(images)], quoteId })
          return InboxMessage.FollowUpSent({ quoteId })
        }).pipe(
          Effect.catch(err =>
            Effect.succeed(InboxMessage.FollowUpFailed({ error: formatApiError(err) })),
          ),
        )
    }),
  )
}
