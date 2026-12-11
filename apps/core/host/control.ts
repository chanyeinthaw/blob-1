import { Schema } from 'effect'

import { RpcChannelSchema, RpcWireMessageSchema } from '@blob-1/plugin-protocol'

export const WorkerStartControl = Schema.Struct({
  type: Schema.Literal('worker.start'),
  worker: Schema.String,
  bundlePath: Schema.String,
  dataDir: Schema.String,
})
export type WorkerStartControl = typeof WorkerStartControl.Type

export const WorkerStopControl = Schema.Struct({
  type: Schema.Literal('worker.stop'),
  worker: Schema.String,
  timeoutMs: Schema.Natural,
})
export type WorkerStopControl = typeof WorkerStopControl.Type

export const WorkerTerminateControl = Schema.Struct({
  type: Schema.Literal('worker.terminate'),
  worker: Schema.String,
})
export type WorkerTerminateControl = typeof WorkerTerminateControl.Type

export const CoreControl = Schema.Union([
  WorkerStartControl,
  WorkerStopControl,
  WorkerTerminateControl,
])
export type CoreControl = typeof CoreControl.Type

export const WorkerExitedReason = Schema.Literals(['exited', 'stopped', 'terminated', 'error'])
export type WorkerExitedReason = typeof WorkerExitedReason.Type

export const WorkerExitedEvent = Schema.Struct({
  type: Schema.Literal('worker.exited'),
  worker: Schema.String,
  reason: WorkerExitedReason,
  error: Schema.optionalKey(Schema.String),
})
export type WorkerExitedEvent = typeof WorkerExitedEvent.Type

const HostControlInput = Schema.Struct({
  type: Schema.Literal('control'),
  control: CoreControl,
})

export const HostRpcEnvelope = Schema.Struct({
  type: Schema.Literal('rpc'),
  worker: Schema.String,
  channel: RpcChannelSchema,
  message: RpcWireMessageSchema,
})
export type HostRpcEnvelope = typeof HostRpcEnvelope.Type

export const HostInputEnvelope = Schema.Union([HostControlInput, HostRpcEnvelope])
export type HostInputEnvelope = typeof HostInputEnvelope.Type

export const HostOutputEnvelope = Schema.Union([HostRpcEnvelope, WorkerExitedEvent])
export type HostOutputEnvelope = typeof HostOutputEnvelope.Type
