import { Schema } from 'effect'
import type { RpcClientError } from 'effect/rpc/RpcClientError'

import type { PluginRpcError } from './protocol/index.ts'

export class IpcError extends Schema.TaggedError<IpcError, { readonly brand: unique symbol }>()(
  'IpcError',
  {
    tag: Schema.String,
    message: Schema.String,
  },
) {}

export const errorMessage = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause)

export const toIpcError = (cause: PluginRpcError | RpcClientError) =>
  new IpcError({
    tag: cause._tag === 'PluginRpcError' ? cause.tag : 'error',
    message: cause.message,
  })
