import { Schema } from 'effect'
import { EmptyPayload, OkReply } from './shared.ts'

/** Whether the server sends the daily usage report. */
export const telemetryRequests = {
  'telemetry.get': { request: EmptyPayload, reply: Schema.Struct({ enabled: Schema.Boolean }) },
  'telemetry.set': { request: Schema.Struct({ enabled: Schema.Boolean }), reply: OkReply },
}
