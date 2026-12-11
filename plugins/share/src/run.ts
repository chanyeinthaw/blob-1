import { BunRuntime, BunWorkerRunner } from '@effect/platform-bun'
import { Deferred, Effect, Exit, Fiber, Layer, ManagedRuntime, Schema, Stream } from 'effect'
import { RpcClient, RpcServer } from 'effect/rpc'

import './agent/install.ts'
import { PluginClient } from './agent/internal.ts'
import { errorMessage, IpcError } from './agent/ipc.ts'
import { agentLayer } from './agent/layer.ts'
import {
  clientProtocol,
  CoreRpc,
  PluginRpc,
  PluginRpcError,
  PROTOCOL_VERSION,
  serverProtocol,
  type StartConfig,
} from './agent/protocol/index.ts'
import type { AgentRuntime, AgentRuntimeEnv } from './agent/runtime.ts'
import { HttpRegistry } from './agent/services/http.ts'
import { MessengerRegistry, type MessengerImplementation } from './agent/services/messenger.ts'
import { ToolRegistry } from './agent/services/tools.ts'
import { startWorkerTransport } from './agent/worker.ts'
import packageJson from '../package.json'
import pluginManifest from '../plugin.json'
import { main } from './plugin.ts'

const pluginMain: BlobPluginMain = main

const isIpcError = Schema.is(IpcError)

const toPluginRpcError = (cause: unknown) =>
  new PluginRpcError({
    tag: isIpcError(cause) ? cause.tag : 'error',
    message: errorMessage(cause),
  })

const program = Effect.scoped(
  Effect.gen(function* () {
    const transport = yield* startWorkerTransport.pipe(Effect.provide(BunWorkerRunner.layer))
    const rpcClientProtocol = yield* clientProtocol(transport.core)
    const client = yield* RpcClient.make(PluginRpc).pipe(
      Effect.provideService(RpcClient.Protocol, rpcClientProtocol),
    )

    const started = yield* Deferred.make<StartConfig>()
    const shutdown = yield* Deferred.make<void>()
    let agentRuntime: AgentRuntime | undefined

    const withAgentEffect = Effect.fn('withAgentEffect')(
      function* <A>(effect: Effect.Effect<A, Error, AgentRuntimeEnv>) {
        const runtime = agentRuntime
        if (runtime === undefined) {
          return yield* new PluginRpcError({ tag: 'error', message: 'Plugin runtime is not ready' })
        }
        const context = yield* Effect.promise(() => runtime.context())
        return yield* effect.pipe(
          Effect.provide(context),
          Effect.mapError(toPluginRpcError),
          Effect.catchDefect(defect => Effect.fail(toPluginRpcError(defect))),
        )
      },
      effect => effect.pipe(Effect.catchDefect(defect => Effect.fail(toPluginRpcError(defect)))),
    )

    const withAgentStream = <A>(stream: Stream.Stream<A, Error, AgentRuntimeEnv>) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const runtime = agentRuntime
          if (runtime === undefined) {
            return yield* new PluginRpcError({
              tag: 'error',
              message: 'Plugin runtime is not ready',
            })
          }
          const context = yield* Effect.promise(() => runtime.context())
          return stream.pipe(
            Stream.provide(context),
            Stream.mapError(toPluginRpcError),
            Stream.catchDefect(defect => Stream.fail(toPluginRpcError(defect))),
          )
        }).pipe(Effect.catchDefect(defect => Effect.fail(toPluginRpcError(defect)))),
      )

    const messengerImplementation = Effect.gen(function* () {
      const registry = yield* MessengerRegistry
      return yield* registry.current
    })

    const dispatchMessenger = <A>(
      dispatch: (
        implementation: MessengerImplementation,
      ) => Effect.Effect<A, Error, AgentRuntimeEnv>,
    ) =>
      withAgentEffect(
        Effect.gen(function* () {
          const implementation = yield* messengerImplementation
          return yield* dispatch(implementation)
        }),
      )

    const shutdownHandler = Effect.fn('shutdown')(function* () {
      yield* Deferred.succeed(shutdown, undefined)
      const runtime = agentRuntime
      if (runtime !== undefined) yield* runtime.disposeEffect
    })

    const handlers = CoreRpc.of({
      start: payload => Deferred.succeed(started, payload).pipe(Effect.as(null)),
      shutdown: shutdownHandler,
      heartbeat: () => Effect.succeed(null),
      'tool.call': payload =>
        withAgentEffect(
          Effect.gen(function* () {
            const registry = yield* ToolRegistry
            return yield* registry.invoke(payload.name, payload.args, payload.context)
          }),
        ),
      'messenger.send': payload =>
        dispatchMessenger(implementation => implementation.send(payload)),
      'messenger.react': payload =>
        dispatchMessenger(implementation => implementation.react(payload)),
      'messenger.renameThread': payload =>
        dispatchMessenger(implementation => implementation.renameThread(payload)),
      'messenger.message': payload =>
        dispatchMessenger(implementation => implementation.message(payload)),
      'messenger.history': payload =>
        dispatchMessenger(implementation => implementation.history(payload)),
      'messenger.search': payload =>
        dispatchMessenger(implementation => implementation.search(payload)),
      'messenger.participants': payload =>
        dispatchMessenger(implementation => implementation.participants(payload)),
      'messenger.channels': payload =>
        dispatchMessenger(implementation => implementation.channels(payload)),
      'messenger.typing': payload =>
        dispatchMessenger(implementation => implementation.typing(payload)),
      'messenger.direct': payload =>
        dispatchMessenger(implementation => implementation.direct(payload)),
      'messenger.resolve': payload =>
        dispatchMessenger(implementation => implementation.resolve(payload)),
      'messenger.resolveThread': payload =>
        withAgentEffect(
          Effect.gen(function* () {
            const implementation = yield* messengerImplementation
            if (implementation.resolveThread === undefined) return null
            return yield* implementation.resolveThread(payload)
          }),
        ),
      'http.request': payload =>
        withAgentStream(
          Stream.unwrap(
            Effect.gen(function* () {
              const registry = yield* HttpRegistry
              return registry.respond(payload)
            }),
          ),
        ),
    })

    const rpcServerProtocol = yield* serverProtocol(transport.plugin)
    yield* RpcServer.make(CoreRpc).pipe(
      Effect.provide(CoreRpc.toLayer(handlers)),
      Effect.provideService(RpcServer.Protocol, rpcServerProtocol),
      Effect.forkScoped,
    )

    const hello = yield* client
      .hello({
        protocol: PROTOCOL_VERSION,
        plugin: pluginManifest.name,
        version: packageJson.version,
      })
      .pipe(Effect.forkChild)
    const start = yield* Deferred.await(started)
    yield* Fiber.join(hello)

    const runtime = ManagedRuntime.make(
      agentLayer(start).pipe(Layer.provideMerge(Layer.succeed(PluginClient, { client }))),
    )
    agentRuntime = runtime

    const mainFiber = runtime.runFork(pluginMain)
    const shutdownWon = yield* Effect.race(
      Fiber.await(mainFiber).pipe(Effect.as(true)),
      Deferred.await(shutdown).pipe(Effect.as(false)),
    )
    if (!shutdownWon) return

    const exit = yield* Fiber.await(mainFiber)
    if (Exit.isFailure(exit)) return yield* Effect.failCause(exit.cause)
    yield* client.ready(undefined, { discard: true }).pipe(Effect.ignore)
    return yield* Deferred.await(shutdown)
  }),
)

BunRuntime.runMain(program)
