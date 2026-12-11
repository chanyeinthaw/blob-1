import { Schema } from 'effect'

export type McpErrorKind =
  | 'config'
  | 'store'
  | 'connect'
  | 'transport'
  | 'unauthorized'
  | 'timeout'
  | 'request'
  | 'oauth'

export class McpError extends Schema.TaggedError<McpError, { readonly brand: unique symbol }>()(
  'McpError',
  {
    operation: Schema.String,
    kind: Schema.Literals([
      'config',
      'store',
      'connect',
      'transport',
      'unauthorized',
      'timeout',
      'request',
      'oauth',
    ]),
    message: Schema.String,
  },
) {}

export const mcpError = (operation: string, kind: McpErrorKind, cause: unknown, message?: string) =>
  new McpError({
    operation,
    kind,
    message: message ?? (cause instanceof Error ? cause.message : String(cause)),
  })
