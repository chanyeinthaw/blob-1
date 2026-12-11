import { Schema } from 'effect'
import { Rpc, RpcGroup } from 'effect/rpc'

import {
  ChannelInfo,
  Fetched,
  Outbound,
  Person,
  Place,
  Reaction,
  Scope,
  Sent,
} from './messenger.ts'
import { PluginRpcError, ToolCallContext } from './shared.ts'

export const HttpKeyValue = Schema.Tuple([Schema.String, Schema.String])
export type HttpKeyValue = typeof HttpKeyValue.Type

export const HttpHeaders = Schema.Array(HttpKeyValue)
export type HttpHeaders = typeof HttpHeaders.Type

export const HttpQuery = Schema.Array(HttpKeyValue)
export type HttpQuery = typeof HttpQuery.Type

export const HttpRouteParams = Schema.Record(Schema.String, Schema.String)
export type HttpRouteParams = typeof HttpRouteParams.Type

export const MessengerSendReply = Sent
export type MessengerSendReply = typeof MessengerSendReply.Type

export const MessengerMessageReply = Fetched
export type MessengerMessageReply = typeof MessengerMessageReply.Type

export const MessengerHistoryReply = Schema.Array(Fetched)
export type MessengerHistoryReply = typeof MessengerHistoryReply.Type

export const MessengerSearchReply = Schema.Array(Fetched)
export type MessengerSearchReply = typeof MessengerSearchReply.Type

export const MessengerParticipantsReply = Schema.Array(Person)
export type MessengerParticipantsReply = typeof MessengerParticipantsReply.Type

export const MessengerChannelsReply = Schema.Array(ChannelInfo)
export type MessengerChannelsReply = typeof MessengerChannelsReply.Type

export const MessengerDirectReply = Place
export type MessengerDirectReply = typeof MessengerDirectReply.Type

export const MessengerResolveReply = Schema.NullOr(
  Schema.Struct({
    place: Place,
    message: Schema.optionalKey(Schema.String),
  }),
)
export type MessengerResolveReply = typeof MessengerResolveReply.Type

export const MessengerResolveThreadReply = Schema.NullOr(Place)
export type MessengerResolveThreadReply = typeof MessengerResolveThreadReply.Type

export const HttpResponseBody = Schema.Struct({
  kind: Schema.Literal('response'),
  status: Schema.Natural,
  headers: HttpHeaders,
  body: Schema.String,
})
export type HttpResponseBody = typeof HttpResponseBody.Type

export const HttpResponseStream = Schema.Struct({
  kind: Schema.Literal('stream'),
  status: Schema.Natural,
  headers: HttpHeaders,
})
export type HttpResponseStream = typeof HttpResponseStream.Type

export const HttpResponseFile = Schema.Struct({
  kind: Schema.Literal('file'),
  headers: HttpHeaders,
  path: Schema.String,
  contentType: Schema.String,
})
export type HttpResponseFile = typeof HttpResponseFile.Type

export const HttpResponse = Schema.Union([HttpResponseBody, HttpResponseFile])
export type HttpResponse = typeof HttpResponse.Type

export const HttpStreamChunk = Schema.Union([HttpResponseStream, Schema.String])
export type HttpStreamChunk = typeof HttpStreamChunk.Type

export const HttpReplyChunk = Schema.Union([
  HttpResponseBody,
  HttpResponseFile,
  Schema.String,
  HttpResponseStream,
])
export type HttpReplyChunk = typeof HttpReplyChunk.Type

export const StartConfig = Schema.Struct({
  agent: Schema.String,
  publicUrl: Schema.NullOr(Schema.String),
  routeBase: Schema.String,
  dataDir: Schema.String,
  workspace: Schema.String,
})
export type StartConfig = typeof StartConfig.Type

export const StartRpc = Rpc.make('start', {
  payload: StartConfig,
  success: Schema.Null,
})

export type HttpRequest = Rpc.Payload<typeof HttpRequestRpc>

export const ShutdownRpc = Rpc.make('shutdown')

export const ToolCallRpc = Rpc.make('tool.call', {
  payload: {
    name: Schema.String,
    args: Schema.Json,
    context: ToolCallContext,
  },
  success: Schema.Json,
  error: PluginRpcError,
})

export const MessengerSendRpc = Rpc.make('messenger.send', {
  payload: Outbound.fields,
  success: MessengerSendReply,
  error: PluginRpcError,
})

export const MessengerReactRpc = Rpc.make('messenger.react', {
  payload: {
    place: Place,
    message: Schema.String,
    reaction: Reaction,
    remove: Schema.Boolean,
  },
  success: Schema.Null,
  error: PluginRpcError,
})

export const MessengerRenameThreadRpc = Rpc.make('messenger.renameThread', {
  payload: { place: Place, name: Schema.String },
  success: Schema.Null,
  error: PluginRpcError,
})

export const MessengerMessageRpc = Rpc.make('messenger.message', {
  payload: { place: Place, message: Schema.String },
  success: MessengerMessageReply,
  error: PluginRpcError,
})

export const MessengerHistoryRpc = Rpc.make('messenger.history', {
  payload: {
    place: Place,
    before: Schema.optionalKey(Schema.String),
    limit: Schema.Natural,
  },
  success: MessengerHistoryReply,
  error: PluginRpcError,
})

export const MessengerSearchRpc = Rpc.make('messenger.search', {
  payload: { scope: Scope, query: Schema.String, limit: Schema.Natural },
  success: MessengerSearchReply,
  error: PluginRpcError,
})

export const MessengerParticipantsRpc = Rpc.make('messenger.participants', {
  payload: { scope: Scope, query: Schema.optionalKey(Schema.String) },
  success: MessengerParticipantsReply,
  error: PluginRpcError,
})

export const MessengerChannelsRpc = Rpc.make('messenger.channels', {
  payload: {
    server: Schema.optionalKey(Schema.String),
    query: Schema.optionalKey(Schema.String),
  },
  success: MessengerChannelsReply,
  error: PluginRpcError,
})

export const MessengerTypingRpc = Rpc.make('messenger.typing', {
  payload: { place: Place },
  success: Schema.Null,
  error: PluginRpcError,
})

export const MessengerDirectRpc = Rpc.make('messenger.direct', {
  payload: { person: Schema.String },
  success: MessengerDirectReply,
  error: PluginRpcError,
})

export const MessengerResolveRpc = Rpc.make('messenger.resolve', {
  payload: { link: Schema.String },
  success: MessengerResolveReply,
  error: PluginRpcError,
})

export const MessengerResolveThreadRpc = Rpc.make('messenger.resolveThread', {
  payload: { place: Place },
  success: MessengerResolveThreadReply,
  error: PluginRpcError,
})

export const HttpRequestRpc = Rpc.make('http.request', {
  payload: {
    method: Schema.String,
    path: Schema.String,
    params: HttpRouteParams,
    query: HttpQuery,
    headers: HttpHeaders,
    remoteAddr: Schema.String,
    body: Schema.String,
  },
  success: HttpReplyChunk,
  error: PluginRpcError,
  stream: true,
})

export type ToolCallRequest = Rpc.Payload<typeof ToolCallRpc>

export const HeartbeatRpc = Rpc.make('heartbeat', {
  success: Schema.Null,
})

export type MessengerSendRequest = Rpc.Payload<typeof MessengerSendRpc>
export type MessengerReactRequest = Rpc.Payload<typeof MessengerReactRpc>
export type MessengerRenameThreadRequest = Rpc.Payload<typeof MessengerRenameThreadRpc>
export type MessengerMessageRequest = Rpc.Payload<typeof MessengerMessageRpc>
export type MessengerHistoryRequest = Rpc.Payload<typeof MessengerHistoryRpc>
export type MessengerSearchRequest = Rpc.Payload<typeof MessengerSearchRpc>
export type MessengerParticipantsRequest = Rpc.Payload<typeof MessengerParticipantsRpc>
export type MessengerChannelsRequest = Rpc.Payload<typeof MessengerChannelsRpc>
export type MessengerTypingRequest = Rpc.Payload<typeof MessengerTypingRpc>
export type MessengerDirectRequest = Rpc.Payload<typeof MessengerDirectRpc>
export type MessengerResolveRequest = Rpc.Payload<typeof MessengerResolveRpc>
export type MessengerResolveThreadRequest = Rpc.Payload<typeof MessengerResolveThreadRpc>

export const CoreRpc = RpcGroup.make(
  StartRpc,
  ShutdownRpc,
  ToolCallRpc,
  MessengerSendRpc,
  MessengerReactRpc,
  MessengerRenameThreadRpc,
  MessengerMessageRpc,
  MessengerHistoryRpc,
  MessengerSearchRpc,
  MessengerParticipantsRpc,
  MessengerChannelsRpc,
  MessengerTypingRpc,
  MessengerDirectRpc,
  MessengerResolveRpc,
  MessengerResolveThreadRpc,
  HttpRequestRpc,
  HeartbeatRpc,
)
