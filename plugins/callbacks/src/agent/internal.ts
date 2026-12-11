import { Context, Deferred, Effect, Layer } from 'effect'
import type { RpcClient } from 'effect/rpc'
import type { RpcClientError } from 'effect/rpc/RpcClientError'

import type { PluginRpc, StartConfig } from './protocol/index.ts'

export type PluginRpcClient = RpcClient.FromGroup<typeof PluginRpc, RpcClientError>

export interface PluginClientService {
  readonly client: PluginRpcClient
}

export class PluginClient extends Context.Service<PluginClient, PluginClientService>()(
  '@blob-1/plugin-callbacks/agent/internal/PluginClient',
) {}

export interface LifecycleService {
  readonly start: Deferred.Deferred<StartConfig>
  readonly shutdown: Deferred.Deferred<void>
}

export class Lifecycle extends Context.Service<Lifecycle, LifecycleService>()(
  '@blob-1/plugin-callbacks/agent/internal/Lifecycle',
) {
  static readonly layer = Layer.effect(
    Lifecycle,
    Effect.gen(function* () {
      const start = yield* Deferred.make<StartConfig>()
      const shutdown = yield* Deferred.make<void>()
      return Lifecycle.of({ start, shutdown })
    }),
  )
}
