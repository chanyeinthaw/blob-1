import { Schema } from 'effect'

export class PluginError extends Schema.TaggedError<
  PluginError,
  { readonly brand: unique symbol }
>()('PluginError', {
  operation: Schema.String,
  message: Schema.String,
}) {}

export const pluginError = (operation: string) => (cause: unknown) =>
  new PluginError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
  })

export class PluginIpcError extends Schema.TaggedError<
  PluginIpcError,
  { readonly brand: unique symbol }
>()('PluginIpcError', {
  tag: Schema.String,
  message: Schema.String,
}) {}

export const ipcError = (tag: string, message: string) => new PluginIpcError({ tag, message })
