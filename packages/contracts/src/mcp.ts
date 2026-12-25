import { Schema } from 'effect'
import { EmptyPayload, OkReply } from './shared.ts'

export const McpServerStatus = Schema.Struct({
  id: Schema.String,
  transport: Schema.Literals(['stdio', 'http']),
  command: Schema.optional(Schema.String),
  args: Schema.optional(Schema.Array(Schema.String)),
  url: Schema.optional(Schema.String),
  enabled: Schema.Boolean,
  auth: Schema.String,
  status: Schema.String,
  error: Schema.optional(Schema.String),
  toolCount: Schema.optional(Schema.Finite),
  /** Whether code mode programs reach its tools. Absent while code mode is off. */
  inCodeMode: Schema.optional(Schema.Boolean),
})
export type McpServerStatus = typeof McpServerStatus.Type

export const McpListPayload = Schema.Struct({
  servers: Schema.Array(McpServerStatus),
})
export type McpListPayload = typeof McpListPayload.Type

export const mcpRequests = {
  'mcp.list': { request: EmptyPayload, reply: McpListPayload },
  'mcp.add': {
    request: Schema.Struct({
      id: Schema.String,
      transport: Schema.Literals(['stdio', 'http']),
      enabled: Schema.optional(Schema.Boolean),
      command: Schema.optional(Schema.String),
      args: Schema.optional(Schema.Array(Schema.String)),
      env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
      url: Schema.optional(Schema.String),
      headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    }),
    reply: OkReply,
  },
  'mcp.remove': { request: Schema.Struct({ id: Schema.String }), reply: OkReply },
  'mcp.setEnabled': {
    request: Schema.Struct({ id: Schema.String, enabled: Schema.Boolean }),
    reply: OkReply,
  },
  'mcp.setCodeMode': {
    request: Schema.Struct({ id: Schema.String, enabled: Schema.Boolean }),
    reply: OkReply,
  },
  'mcp.reconnect': {
    request: Schema.Struct({ id: Schema.optional(Schema.String) }),
    reply: OkReply,
  },
  'mcp.logout': { request: Schema.Struct({ id: Schema.String }), reply: OkReply },
} as const
