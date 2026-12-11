import { BunServices } from '@effect/platform-bun'
import { Effect, Layer } from 'effect'
import { FetchHttpClient, HttpClient } from 'effect/http'
import { SqlClient } from 'effect/sql'

import { Access, accessLayer } from '../access/Access.ts'
import { Calendar } from '../calendar/Calendar.ts'
import { AgentInbox, PendingEvents } from '../loops/index.ts'
import { McpPool, McpTools } from '../mcp/index.ts'
import { MemoryStore } from '../memory/index.ts'
import { Messengers, WebChat } from '../messengers/index.ts'
import {
  PluginRuntime,
  Plugins,
  PluginStore,
  pluginChangeEventsLayer,
  pluginStoreLayer,
  pluginsLayer,
} from '../plugins/index.ts'
// oxlint-disable-next-line effect-local/no-service-constructor-imports -- composition root wires the secrets/runtime cycle breaker before either service layer is built
import { makePluginSecretsRestartHook } from '../plugins/index.ts'
import { seedBuiltinPlugins } from '../plugins/seedBuiltins.ts'
import { PluginSecretsHook, pluginSecretsLayer } from '../secrets/PluginSecrets.ts'
import { SecretsStore, secretsStoreLayer } from '../secrets/store.ts'
import type { AppKey, DerivedKey } from '../store/crypto.ts'
import { openDatabase } from '../store/openDatabase.ts'
import { pluginKvLayer } from '../store/PluginKv.ts'
import { Sealer } from '../store/Sealer.ts'
import { TaskSessionStore } from '../tasks/index.ts'
import { WebApi, webApiLayer } from '../web/api/index.ts'
import { webShellLayer } from '../web/server.ts'
import {
  AgentRegistryStore,
  decideWithAgentModel,
  resolvePluginModel,
  startAgentSupervisor,
  workspaceForAgent,
} from './agents.ts'
import { loadMcpServers, mcpOAuthStoreLayer } from './mcp.ts'

export type ServeServices =
  | Access
  | McpPool
  | PluginRuntime
  | Plugins
  | PluginStore
  | Sealer
  | WebChat
  | SecretsStore
  | PendingEvents
  | PluginSecretsHook

export interface ServeLayerOptions {
  readonly dataDir: string
  readonly distDir: string
  readonly skillsDir: string
  readonly publicUrl: URL | undefined
  readonly unix: string
  readonly key: DerivedKey
  readonly appKey: AppKey
}

export const serveLayer = (options: ServeLayerOptions) => {
  const restartHook = makePluginSecretsRestartHook()

  const startup = Layer.effectDiscard(
    Effect.gen(function* () {
      const pool = yield* McpPool
      const servers = yield* loadMcpServers
      yield* pool.configure(servers)
      yield* startAgentSupervisor(options.dataDir, options.skillsDir)
      yield* seedBuiltinPlugins({ dataDir: options.dataDir }).pipe(Effect.forkScoped)
    }),
  )

  const pluginRuntimeLayer = Layer.unwrap(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const sealer = yield* Sealer
      const http = yield* HttpClient.HttpClient
      const registry = yield* AgentRegistryStore
      return PluginRuntime.layer({
        dataDir: options.dataDir,
        appKey: options.appKey,
        workspaceForAgent: agentId => workspaceForAgent(options.dataDir, agentId),
        resolveModel: (agentId, role) =>
          resolvePluginModel(registry, agentId, role).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.provideService(Sealer, sealer),
            Effect.provideService(HttpClient.HttpClient, http),
          ),
        decide: (agentId, request) =>
          decideWithAgentModel(agentId, request).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.provideService(Sealer, sealer),
            Effect.provideService(HttpClient.HttpClient, http),
          ),
      })
    }),
  )

  const shellLayer = Layer.unwrap(
    Effect.gen(function* () {
      const api = yield* WebApi
      const services = yield* Effect.context<ServeServices | HttpClient.HttpClient>()
      return webShellLayer(
        {
          unix: options.unix,
          distDir: options.distDir,
          publicUrl: options.publicUrl,
          api,
        },
        services,
      )
    }),
  )

  const stores = AgentRegistryStore.layer.pipe(
    Layer.provideMerge(TaskSessionStore.layer),
    Layer.provideMerge(MemoryStore.layer),
    Layer.provideMerge(pluginKvLayer),
    Layer.provideMerge(pluginStoreLayer),
    Layer.provideMerge(pluginChangeEventsLayer),
    Layer.provideMerge(secretsStoreLayer),
    Layer.provideMerge(pluginSecretsLayer),
    Layer.provideMerge(restartHook.layer),
    Layer.provideMerge(Sealer.layer(options.key)),
    Layer.provideMerge(accessLayer),
    Layer.provideMerge(openDatabase(`${options.dataDir}/agent.db`)),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(BunServices.layer),
  )

  return startup.pipe(
    Layer.provideMerge(shellLayer),
    Layer.provideMerge(webApiLayer),
    Layer.provideMerge(pluginsLayer(options.dataDir, restartHook)),
    Layer.provideMerge(pluginRuntimeLayer),
    Layer.provideMerge(McpTools.layer),
    Layer.provideMerge(McpPool.layer()),
    Layer.provideMerge(mcpOAuthStoreLayer),
    Layer.provideMerge(Calendar.layer({ agentIds: ['default'] })),
    Layer.provideMerge(WebChat.layer({ notify: () => undefined })),
    Layer.provideMerge(Messengers.layer({})),
    Layer.provideMerge(AgentInbox.layer),
    Layer.provideMerge(PendingEvents.layer),
    Layer.provideMerge(stores),
  )
}
