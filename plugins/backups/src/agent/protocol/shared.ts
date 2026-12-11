import { Schema } from 'effect'

export const PROTOCOL_VERSION = 2

export class PluginRpcError extends Schema.TaggedError<
  PluginRpcError,
  { readonly brand: unique symbol }
>()('PluginRpcError', {
  tag: Schema.String,
  message: Schema.String,
}) {}

export const pluginRpcError = (tag: string, message: string) => new PluginRpcError({ tag, message })

export const TurnOrigin = Schema.Literals(['web', 'messenger', 'schedule', 'event', 'task'])
export type TurnOrigin = typeof TurnOrigin.Type

export const ToolScope = Schema.Literals(['chat', 'task'])
export type ToolScope = typeof ToolScope.Type

export const ToolCallContext = Schema.Struct({
  origin: TurnOrigin,
  scope: ToolScope,
})
export type ToolCallContext = typeof ToolCallContext.Type
