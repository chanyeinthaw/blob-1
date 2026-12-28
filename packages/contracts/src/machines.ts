import { Schema } from 'effect'
import { RunningTask } from './chat.ts'
import { EmptyPayload, OkReply } from './shared.ts'

/** Another computer the agent may work on. */
export const Machine = Schema.Struct({
  name: Schema.String,
  /** Such as `Darwin arm64`. Empty until it was online once. */
  system: Schema.String,
  version: Schema.String,
  online: Schema.Boolean,
  seenAt: Schema.Finite,
  createdAt: Schema.Finite,
})
export type Machine = typeof Machine.Type

/** The agent's offer to connect one, which waits over the composer. */
export const MachineAsk = Schema.Struct({
  id: Schema.String,
  reason: Schema.String,
  createdAt: Schema.Finite,
})
export type MachineAsk = typeof MachineAsk.Type

export const MachinesPayload = Schema.Struct({
  machines: Schema.Array(Machine),
  asks: Schema.Array(MachineAsk),
})
export type MachinesPayload = typeof MachinesPayload.Type

export const machineRequests = {
  'machines.list': { request: EmptyPayload, reply: MachinesPayload },
  /** What runs on one now and what ran there last. An empty name is the server. */
  'machines.tasks': {
    request: Schema.Struct({ name: Schema.String }),
    reply: Schema.Struct({ tasks: Schema.Array(RunningTask) }),
  },
  /** Makes the command that connects a computer once. `url` is where the app finds the server, for one without a public address. */
  'machines.startCode': {
    request: Schema.Struct({ url: Schema.String, ask: Schema.optional(Schema.String) }),
    reply: Schema.Struct({ command: Schema.String, expiresAt: Schema.Finite }),
  },
  'machines.dismiss': { request: Schema.Struct({ id: Schema.String }), reply: OkReply },
  'machines.remove': { request: Schema.Struct({ name: Schema.String }), reply: OkReply },
} as const
