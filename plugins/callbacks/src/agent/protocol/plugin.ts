import { Schema } from 'effect'
import { Rpc, RpcGroup } from 'effect/rpc'

import {
  CompletionRequest,
  DecisionRequest,
  DecisionResponse,
  LlmCompletionChunk,
  LlmRole,
} from './llm.ts'
import { AgentInput } from './messenger.ts'
import { PluginRpcError, ToolScope } from './shared.ts'

export const ToolRegistration = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  scope: Schema.NonEmptyArray(ToolScope),
  inputSchema: Schema.JsonObject,
})
export type ToolRegistration = typeof ToolRegistration.Type

export const HttpRoute = Schema.Struct({
  method: Schema.String,
  path: Schema.String,
  auth: Schema.Literals(['public', 'signed-in']),
  maxBody: Schema.optionalKey(Schema.Natural),
})
export type HttpRoute = typeof HttpRoute.Type

export const KvEntry = Schema.Struct({
  key: Schema.String,
  value: Schema.Json,
  version: Schema.Natural,
})
export type KvEntry = typeof KvEntry.Type

export const KvGetReply = Schema.NullOr(KvEntry)
export type KvGetReply = typeof KvGetReply.Type

export const KvListReply = Schema.Array(KvEntry)
export type KvListReply = typeof KvListReply.Type

export const KvSetOperation = Schema.Struct({
  op: Schema.Literal('set'),
  key: Schema.String,
  value: Schema.Json,
  ifVersion: Schema.optionalKey(Schema.Natural),
})
export type KvSetOperation = typeof KvSetOperation.Type

export const KvDeleteOperation = Schema.Struct({
  op: Schema.Literal('delete'),
  key: Schema.String,
})
export type KvDeleteOperation = typeof KvDeleteOperation.Type

export const KvBatchOperation = Schema.Union([KvSetOperation, KvDeleteOperation])
export type KvBatchOperation = typeof KvBatchOperation.Type

export const SecretsGetReply = Schema.NullOr(Schema.String)
export type SecretsGetReply = typeof SecretsGetReply.Type

export const SecretsListReply = Schema.Array(Schema.String)
export type SecretsListReply = typeof SecretsListReply.Type

export const BackupCreateReply = Schema.Struct({
  path: Schema.String,
  bytes: Schema.Natural,
  createdAt: Schema.Natural,
  sha256: Schema.String,
})
export type BackupCreateReply = typeof BackupCreateReply.Type

export const KV_CONFLICT_ERROR_TAG = 'conflict'

export const HelloRpc = Rpc.make('hello', {
  payload: {
    protocol: Schema.Natural,
    plugin: Schema.String,
    version: Schema.String,
  },
  success: Schema.Null,
  error: PluginRpcError,
})

export const ToolsRegisterRpc = Rpc.make('tools.register', {
  payload: { tools: Schema.Array(ToolRegistration) },
  success: Schema.Null,
  error: PluginRpcError,
})

export const MessengerRegisterRpc = Rpc.make('messenger.register', {
  payload: { name: Schema.String },
  success: Schema.Null,
  error: PluginRpcError,
})

export const HttpRegisterRpc = Rpc.make('http.register', {
  payload: { routes: Schema.Array(HttpRoute) },
  success: Schema.Null,
  error: PluginRpcError,
})

export const LlmCompleteRpc = Rpc.make('llm.complete', {
  payload: { role: LlmRole, request: CompletionRequest },
  success: LlmCompletionChunk,
  error: PluginRpcError,
  stream: true,
})

export const DecisionDecideRpc = Rpc.make('decision.decide', {
  payload: DecisionRequest.fields,
  success: DecisionResponse,
  error: PluginRpcError,
})

export const AgentWakeRpc = Rpc.make('agent.wake', {
  payload: { input: AgentInput },
  success: Schema.Null,
  error: PluginRpcError,
})

export const AgentSteerRpc = Rpc.make('agent.steer', {
  payload: { input: AgentInput },
  success: Schema.Null,
  error: PluginRpcError,
})

export const BackupCreateRpc = Rpc.make('backup.create', {
  success: BackupCreateReply,
  error: PluginRpcError,
})

export const KvGetRpc = Rpc.make('kv.get', {
  payload: { key: Schema.String },
  success: KvGetReply,
  error: PluginRpcError,
})

export const KvSetRpc = Rpc.make('kv.set', {
  payload: {
    key: Schema.String,
    value: Schema.Json,
    ifVersion: Schema.optionalKey(Schema.Natural),
  },
  success: KvEntry,
  error: PluginRpcError,
})

export const KvListRpc = Rpc.make('kv.list', {
  payload: { prefix: Schema.String },
  success: KvListReply,
  error: PluginRpcError,
})

export const KvDeleteRpc = Rpc.make('kv.delete', {
  payload: { key: Schema.String },
  success: Schema.Null,
  error: PluginRpcError,
})

export const KvBatchRpc = Rpc.make('kv.batch', {
  payload: { ops: Schema.Array(KvBatchOperation) },
  success: Schema.Null,
  error: PluginRpcError,
})

export const SecretsGetRpc = Rpc.make('secrets.get', {
  payload: { name: Schema.String },
  success: SecretsGetReply,
  error: PluginRpcError,
})

export const SecretsSetRpc = Rpc.make('secrets.set', {
  payload: { name: Schema.String, value: Schema.String },
  success: Schema.Null,
  error: PluginRpcError,
})

export const SecretsDeleteRpc = Rpc.make('secrets.delete', {
  payload: { name: Schema.String },
  success: Schema.Null,
  error: PluginRpcError,
})

export const SecretsListRpc = Rpc.make('secrets.list', {
  success: SecretsListReply,
  error: PluginRpcError,
})

export const LogRpc = Rpc.make('log', {
  payload: {
    level: Schema.Literals(['debug', 'info', 'warn', 'error']),
    text: Schema.String,
  },
})

export const ReadyRpc = Rpc.make('ready')

export const PluginRpc = RpcGroup.make(
  HelloRpc,
  ToolsRegisterRpc,
  MessengerRegisterRpc,
  HttpRegisterRpc,
  LlmCompleteRpc,
  DecisionDecideRpc,
  AgentWakeRpc,
  AgentSteerRpc,
  BackupCreateRpc,
  KvGetRpc,
  KvSetRpc,
  KvListRpc,
  KvDeleteRpc,
  KvBatchRpc,
  SecretsGetRpc,
  SecretsSetRpc,
  SecretsDeleteRpc,
  SecretsListRpc,
  LogRpc,
  ReadyRpc,
)

type PluginRpcUnion =
  | typeof HelloRpc
  | typeof ToolsRegisterRpc
  | typeof MessengerRegisterRpc
  | typeof HttpRegisterRpc
  | typeof LlmCompleteRpc
  | typeof DecisionDecideRpc
  | typeof AgentWakeRpc
  | typeof AgentSteerRpc
  | typeof BackupCreateRpc
  | typeof KvGetRpc
  | typeof KvSetRpc
  | typeof KvListRpc
  | typeof KvDeleteRpc
  | typeof KvBatchRpc
  | typeof SecretsGetRpc
  | typeof SecretsSetRpc
  | typeof SecretsDeleteRpc
  | typeof SecretsListRpc
  | typeof LogRpc
  | typeof ReadyRpc

export type PluginRpcHandlers = {
  readonly [Current in PluginRpcUnion as Current['_tag']]: Rpc.ToHandlerFn<Current, never>
}
