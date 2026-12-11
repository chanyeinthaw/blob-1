import { Schema } from 'effect'

const StdioTransportConfig = Schema.Struct({
  type: Schema.Literal('stdio'),
  command: Schema.String,
  args: Schema.Array(Schema.String),
  env: Schema.Record(Schema.String, Schema.String),
})
type StdioTransportConfig = typeof StdioTransportConfig.Type

export const HttpTransportConfig = Schema.Struct({
  type: Schema.Literal('http'),
  url: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
})
export type HttpTransportConfig = typeof HttpTransportConfig.Type

const McpTransportConfig = Schema.Union([StdioTransportConfig, HttpTransportConfig])
type McpTransportConfig = typeof McpTransportConfig.Type

export const McpServerId = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^[a-z0-9-]+$/, {
      message: 'use lowercase letters, digits and -',
    }),
  ),
)
export type McpServerId = typeof McpServerId.Type

export const McpServerConfig = Schema.Struct({
  id: McpServerId,
  transport: McpTransportConfig,
  enabled: Schema.Boolean,
})
export type McpServerConfig = typeof McpServerConfig.Type

type McpTransportKind = McpTransportConfig['type']
type McpAuthKind = 'none' | 'headers' | 'oauth'
type McpConnectionStatus =
  | 'connected'
  | 'connecting'
  | 'disconnected'
  | 'needs-login'
  | 'error'
  | 'idle'

export interface ServerStatus {
  readonly id: string
  readonly transport: McpTransportKind
  readonly command?: string
  readonly args?: ReadonlyArray<string>
  readonly url?: string
  readonly enabled: boolean
  readonly auth: McpAuthKind
  readonly status: McpConnectionStatus
  readonly error?: string
  readonly toolCount?: number
}

export interface ServerDescription {
  readonly id: string
  readonly description: string
}

export interface ToolSummary {
  readonly name: string
  readonly description: string
}
