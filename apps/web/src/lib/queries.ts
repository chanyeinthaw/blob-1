import { Api, ApiError } from '@blob-1/client/api'
import { requests, type RequestPayload, type RequestType } from '@blob-1/contracts'
import { Effect, Layer, Option, Schema, Stream } from 'effect'
import { HttpClient, HttpClientResponse } from 'effect/http'
import { KeyValueStore } from 'effect/persistence'
import { AsyncResult, Reactivity } from 'effect/reactivity'
import { Command, Query, QueryPersistence } from 'effect/ui'

import { formatApiError, type DisplayableError } from './runtime'

const STALE_TIME = '10 seconds'
const IDLE_TTL = '10 minutes'
const PERSIST_VERSION = '3'

const encodeStringArrayJson = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)))

export function queryValue<A, E>(result: AsyncResult.AsyncResult<A, E>): A | undefined {
  return Option.getOrUndefined(AsyncResult.value(result))
}

export function queryErrorMessage<A, E extends DisplayableError>(
  result: AsyncResult.AsyncResult<A, E>,
  fallback: string,
): string {
  const err = AsyncResult.error(result)
  return err._tag === 'Some' ? formatApiError(err.value) : fallback
}

const apiLayerFor = <K extends RequestType>(type: K) =>
  Effect.gen(function* () {
    const api = yield* Api
    return (args: RequestPayload<K>) => api.request(type, args)
  })

export const queryPersistPrefix = (): string => `blob1:q:${''}`

export const clearPersistedQueries: Effect.Effect<void, never, KeyValueStore.KeyValueStore> =
  Effect.gen(function* () {
    const kvs = yield* KeyValueStore.KeyValueStore
    const start = `${encodeStringArrayJson([queryPersistPrefix()]).slice(0, -1)},`
    yield* kvs.clearPrefix(start).pipe(Effect.ignore)
  })

export class ChatHistoryQuery extends Query.Service<ChatHistoryQuery>()('blob1/chat.history', {
  args: requests['chat.history'].request,
  success: requests['chat.history'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  persist: true,
  reactivityKeys: () => ['chat', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('chat.history'))
}

export class ChatSearchQuery extends Query.Service<ChatSearchQuery>()('blob1/chat.search', {
  args: requests['chat.search'].request,
  success: requests['chat.search'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  reactivityKeys: () => ['chat', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('chat.search'))
}

export class ChatThreadQuery extends Query.Service<ChatThreadQuery>()('blob1/chat.thread', {
  args: requests['chat.thread'].request,
  success: requests['chat.thread'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  reactivityKeys: () => ['chat', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('chat.thread'))
}

export class ChatUnreadQuery extends Query.Service<ChatUnreadQuery>()('blob1/chat.unread', {
  args: requests['chat.unread'].request,
  success: requests['chat.unread'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  persist: true,
  reactivityKeys: () => ['chat', 'inbox', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('chat.unread'))
}

export class InboxListQuery extends Query.Service<InboxListQuery>()('blob1/inbox.list', {
  args: requests['inbox.list'].request,
  success: requests['inbox.list'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  persist: true,
  reactivityKeys: () => ['inbox', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('inbox.list'))
}

export class InboxItemQuery extends Query.Service<InboxItemQuery>()('blob1/inbox.get', {
  args: requests['inbox.get'].request,
  success: requests['inbox.get'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  reactivityKeys: () => ['inbox', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('inbox.get'))
}

export class SchedulesQuery extends Query.Service<SchedulesQuery>()('blob1/schedules.get', {
  args: requests['schedules.get'].request,
  success: requests['schedules.get'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  persist: true,
  reactivityKeys: () => ['schedule', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('schedules.get'))
}

export class ScheduleOccurrencesQuery extends Query.Service<ScheduleOccurrencesQuery>()(
  'blob1/schedules.occurrences',
  {
    args: requests['schedules.occurrences'].request,
    success: requests['schedules.occurrences'].reply,
    error: ApiError,
    staleTime: STALE_TIME,
    idleTimeToLive: IDLE_TTL,
    reactivityKeys: () => ['schedule', 'resync'],
  },
) {
  static readonly layer = this.toLayer(apiLayerFor('schedules.occurrences'))
}

export class GeneralQuery extends Query.Service<GeneralQuery>()('blob1/general.get', {
  args: requests['general.get'].request,
  success: requests['general.get'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  persist: true,
  reactivityKeys: () => ['general', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('general.get'))
}

export class PushStatusQuery extends Query.Service<PushStatusQuery>()('blob1/push.status', {
  args: requests['push.status'].request,
  success: requests['push.status'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  persist: true,
  reactivityKeys: () => ['push', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('push.status'))
}

export class UsageQuery extends Query.Service<UsageQuery>()('blob1/usage.get', {
  args: requests['usage.get'].request,
  success: requests['usage.get'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  persist: true,
  reactivityKeys: () => ['usage', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('usage.get'))
}

export class ModelsQuery extends Query.Service<ModelsQuery>()('blob1/models.get', {
  args: requests['models.get'].request,
  success: requests['models.get'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  persist: true,
  reactivityKeys: () => ['models', 'providers', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('models.get'))
}

export class ProvidersQuery extends Query.Service<ProvidersQuery>()('blob1/providers.list', {
  args: requests['providers.list'].request,
  success: requests['providers.list'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  persist: true,
  reactivityKeys: () => ['models', 'providers', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('providers.list'))
}

export class SkillsQuery extends Query.Service<SkillsQuery>()('blob1/skills.list', {
  args: requests['skills.list'].request,
  success: requests['skills.list'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  persist: true,
  reactivityKeys: () => ['skills', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('skills.list'))
}

export class SkillDetailQuery extends Query.Service<SkillDetailQuery>()('blob1/skills.read', {
  args: requests['skills.read'].request,
  success: requests['skills.read'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  reactivityKeys: () => ['skills', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('skills.read'))
}

export class SecretsQuery extends Query.Service<SecretsQuery>()('blob1/secrets.list', {
  args: requests['secrets.list'].request,
  success: requests['secrets.list'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  reactivityKeys: () => ['secrets', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('secrets.list'))
}

export class SecretCardsQuery extends Query.Service<SecretCardsQuery>()('blob1/secrets.cards', {
  args: requests['secrets.cards'].request,
  success: requests['secrets.cards'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  reactivityKeys: () => ['secrets', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('secrets.cards'))
}

export class BrowserAsksQuery extends Query.Service<BrowserAsksQuery>()('blob1/browser.asks', {
  args: requests['browser.asks'].request,
  success: requests['browser.asks'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  reactivityKeys: () => ['browser', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('browser.asks'))
}

export class MachinesQuery extends Query.Service<MachinesQuery>()('blob1/machines.list', {
  args: requests['machines.list'].request,
  success: requests['machines.list'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  reactivityKeys: () => ['machines', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('machines.list'))
}

export class MachineTasksQuery extends Query.Service<MachineTasksQuery>()('blob1/machines.tasks', {
  args: requests['machines.tasks'].request,
  success: requests['machines.tasks'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  reactivityKeys: () => ['tasks', 'chat', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('machines.tasks'))
}

export class BrowserStatusQuery extends Query.Service<BrowserStatusQuery>()(
  'blob1/browser.status',
  {
    args: requests['browser.status'].request,
    success: requests['browser.status'].reply,
    error: ApiError,
    staleTime: STALE_TIME,
    idleTimeToLive: IDLE_TTL,
    reactivityKeys: () => ['browser', 'resync'],
  },
) {
  static readonly layer = this.toLayer(apiLayerFor('browser.status'))
}

export class SecretLinksQuery extends Query.Service<SecretLinksQuery>()('blob1/secrets.links', {
  args: requests['secrets.links'].request,
  success: requests['secrets.links'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  reactivityKeys: () => ['secrets', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('secrets.links'))
}

export class McpQuery extends Query.Service<McpQuery>()('blob1/mcp.list', {
  args: requests['mcp.list'].request,
  success: requests['mcp.list'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  persist: true,
  reactivityKeys: () => ['mcp', 'resync'],
  refetchInterval: result =>
    AsyncResult.isSuccess(result) &&
    result.value.servers.some(s => s.enabled && (s.status === 'connecting' || s.status === 'idle'))
      ? '1500 millis'
      : undefined,
}) {
  static readonly layer = this.toLayer(apiLayerFor('mcp.list'))
}

export class BackupsQuery extends Query.Service<BackupsQuery>()('blob1/backups.get', {
  args: requests['backups.get'].request,
  success: requests['backups.get'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  reactivityKeys: () => ['backups', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('backups.get'))
}

export class BackupRemoteListQuery extends Query.Service<BackupRemoteListQuery>()(
  'blob1/backups.list',
  {
    args: requests['backups.list'].request,
    success: requests['backups.list'].reply,
    error: ApiError,
    staleTime: '30 seconds',
    idleTimeToLive: IDLE_TTL,
    reactivityKeys: () => ['backups', 'resync'],
  },
) {
  static readonly layer = this.toLayer(apiLayerFor('backups.list'))
}

export class DiscordQuery extends Query.Service<DiscordQuery>()('blob1/discord.status', {
  args: requests['discord.status'].request,
  success: requests['discord.status'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  persist: true,
  reactivityKeys: () => ['discord', 'secrets', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('discord.status'))
}

export class SlackQuery extends Query.Service<SlackQuery>()('blob1/slack.status', {
  args: requests['slack.status'].request,
  success: requests['slack.status'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  persist: true,
  reactivityKeys: () => ['slack', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('slack.status'))
}

export class BridgesQuery extends Query.Service<BridgesQuery>()('blob1/bridges.status', {
  args: requests['bridges.status'].request,
  success: requests['bridges.status'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  persist: true,
  reactivityKeys: () => ['bridges', 'browser', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('bridges.status'))
}

export class AttentionQuery extends Query.Service<AttentionQuery>()('blob1/attention.get', {
  args: requests['attention.get'].request,
  success: requests['attention.get'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  persist: true,
  reactivityKeys: () => ['attention', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('attention.get'))
}

export class WebhooksQuery extends Query.Service<WebhooksQuery>()('blob1/webhooks.list', {
  args: requests['webhooks.list'].request,
  success: requests['webhooks.list'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  persist: true,
  reactivityKeys: () => ['webhooks', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('webhooks.list'))
}

export class FilesQuery extends Query.Service<FilesQuery>()('blob1/files.list', {
  args: requests['files.list'].request,
  success: requests['files.list'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  reactivityKeys: () => ['files', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('files.list'))
}

export class FileQuery extends Query.Service<FileQuery>()('blob1/files.get', {
  args: requests['files.get'].request,
  success: requests['files.get'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  reactivityKeys: () => ['files', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('files.get'))
}

/** What a text file says. */
export class FileTextQuery extends Query.Service<FileTextQuery>()('blob1/files.text', {
  args: Schema.Struct({ id: Schema.String }),
  success: Schema.String,
  error: ApiError,
  staleTime: '1 hour',
  idleTimeToLive: '1 minute',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient
      return ({ id }) =>
        http.get(`/api/files/${id}`).pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap(response => response.text),
          Effect.mapError(() => new ApiError({ message: 'Could not open this file' })),
        )
    }),
  )
}

export class FilesReadingQuery extends Query.Service<FilesReadingQuery>()('blob1/files.reading', {
  args: requests['files.reading'].request,
  success: requests['files.reading'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  reactivityKeys: () => ['files', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('files.reading'))
}

export class SharingQuery extends Query.Service<SharingQuery>()('blob1/telemetry.get', {
  args: requests['telemetry.get'].request,
  success: requests['telemetry.get'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  reactivityKeys: () => ['telemetry', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('telemetry.get'))
}

export class FileCopyingQuery extends Query.Service<FileCopyingQuery>()('blob1/backups.copying', {
  args: requests['backups.copying'].request,
  success: requests['backups.copying'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  reactivityKeys: () => ['backups', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('backups.copying'))
}

export class TasksQuery extends Query.Service<TasksQuery>()('blob1/chat.tasks', {
  args: requests['chat.tasks'].request,
  success: requests['chat.tasks'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  reactivityKeys: () => ['tasks', 'chat', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('chat.tasks'))
}

export class JobQuery extends Query.Service<JobQuery>()('blob1/chat.job', {
  args: requests['chat.job'].request,
  success: requests['chat.job'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  reactivityKeys: () => ['tasks', 'chat', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('chat.job'))
}

export class InboxFollowUpsQuery extends Query.Service<InboxFollowUpsQuery>()(
  'blob1/inbox.followUps',
  {
    args: requests['inbox.followUps'].request,
    success: requests['inbox.followUps'].reply,
    error: ApiError,
    staleTime: STALE_TIME,
    idleTimeToLive: IDLE_TTL,
    reactivityKeys: () => ['chat', 'inbox', 'resync'],
  },
) {
  static readonly layer = this.toLayer(apiLayerFor('inbox.followUps'))
}

export class CatchUpOverviewQuery extends Query.Service<CatchUpOverviewQuery>()(
  'blob1/catchup.overview',
  {
    args: requests['catchup.overview'].request,
    success: requests['catchup.overview'].reply,
    error: ApiError,
    staleTime: STALE_TIME,
    idleTimeToLive: IDLE_TTL,
    persist: true,
    reactivityKeys: () => ['catchup', 'folds', 'resync'],
  },
) {
  static readonly layer = this.toLayer(apiLayerFor('catchup.overview'))
}

export class CatchUpListQuery extends Query.Service<CatchUpListQuery>()('blob1/catchup.list', {
  args: requests['catchup.list'].request,
  success: requests['catchup.list'].reply,
  error: ApiError,
  staleTime: STALE_TIME,
  idleTimeToLive: IDLE_TTL,
  persist: true,
  reactivityKeys: () => ['catchup', 'resync'],
}) {
  static readonly layer = this.toLayer(apiLayerFor('catchup.list'))
}

export const AllQueryFetchersLayer = Layer.mergeAll(
  CatchUpOverviewQuery.layer,
  CatchUpListQuery.layer,
  TasksQuery.layer,
  JobQuery.layer,
  InboxFollowUpsQuery.layer,
  ChatHistoryQuery.layer,
  ChatSearchQuery.layer,
  ChatThreadQuery.layer,
  ChatUnreadQuery.layer,
  InboxListQuery.layer,
  InboxItemQuery.layer,
  SchedulesQuery.layer,
  ScheduleOccurrencesQuery.layer,
  GeneralQuery.layer,
  PushStatusQuery.layer,
  UsageQuery.layer,
  ModelsQuery.layer,
  ProvidersQuery.layer,
  SkillsQuery.layer,
  SkillDetailQuery.layer,
  SecretsQuery.layer,
  SecretCardsQuery.layer,
  BrowserAsksQuery.layer,
  BrowserStatusQuery.layer,
  MachinesQuery.layer,
  MachineTasksQuery.layer,
  SecretLinksQuery.layer,
  McpQuery.layer,
  BackupsQuery.layer,
  BackupRemoteListQuery.layer,
  DiscordQuery.layer,
  SlackQuery.layer,
  BridgesQuery.layer,
  AttentionQuery.layer,
  WebhooksQuery.layer,
  FilesQuery.layer,
  FileQuery.layer,
  FileTextQuery.layer,
  FilesReadingQuery.layer,
  SharingQuery.layer,
  FileCopyingQuery.layer,
)

const wsReactivityBridgeLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const api = yield* Api
    const reactivity = yield* Reactivity.Reactivity
    yield* api.changes.pipe(
      Stream.runForEach(change =>
        reactivity.invalidate([change.type === 'resync' ? 'resync' : change.topic]),
      ),
      Effect.forkScoped,
    )
  }),
)

const queryPersistenceLayer = Layer.suspend(() =>
  QueryPersistence.layerKvs({
    prefix: queryPersistPrefix(),
    maxAge: '1 day',
    version: PERSIST_VERSION,
  }),
)

export class InvalidateQueries extends Command.Service<InvalidateQueries>()('queries/Invalidate', {
  args: { keys: Schema.Array(Schema.String) },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const reactivity = yield* Reactivity.Reactivity
      return ({ keys }) => reactivity.invalidate(keys)
    }),
  )
}

const queryAndBridgeLayer = Layer.mergeAll(
  Query.layer({ idleTimeToLive: IDLE_TTL }).pipe(Layer.provide(queryPersistenceLayer)),
  wsReactivityBridgeLayer,
  InvalidateQueries.layer,
).pipe(Layer.provideMerge(Reactivity.layer))

export const AuthenticatedQueryLayer = Layer.mergeAll(queryAndBridgeLayer, AllQueryFetchersLayer)

export const prefetchAllQueries = Effect.all(
  [
    ChatHistoryQuery.prefetch({ limit: 60 }),
    ChatUnreadQuery.prefetch({}),
    InboxListQuery.prefetch({ limit: 50 }),
    CatchUpOverviewQuery.prefetch({}),
    SchedulesQuery.prefetch({}),
    GeneralQuery.prefetch({}),
    PushStatusQuery.prefetch({}),
    UsageQuery.prefetch({ days: 7 }),
    ModelsQuery.prefetch({}),
    ProvidersQuery.prefetch({}),
    SkillsQuery.prefetch({}),
    SecretsQuery.prefetch({}),
    McpQuery.prefetch({}),
    BackupsQuery.prefetch({}),
    DiscordQuery.prefetch({}),
    SlackQuery.prefetch({}),
    BridgesQuery.prefetch({}),
    AttentionQuery.prefetch({}),
    WebhooksQuery.prefetch({}),
    FilesReadingQuery.prefetch({}),
    SharingQuery.prefetch({}),
  ],
  { concurrency: 'unbounded', discard: true },
)
