import {
  Cause,
  Deferred,
  Effect,
  Exit,
  PlatformError,
  Queue,
  Ref,
  Schema,
  Scope,
  Semaphore,
  Stream,
} from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { RpcClient, RpcServer } from 'effect/rpc'
import type { RpcClientError } from 'effect/rpc/RpcClientError'

import {
  clientProtocol,
  CoreRpc,
  PluginRpc,
  serverProtocol,
  type PluginRpcHandlers,
  type RpcChannel,
  type RpcConnection,
  type RpcWireMessage,
} from '@blob-1/plugin-protocol'
import {
  HostInputEnvelope,
  HostOutputEnvelope,
  type CoreControl,
  type HostRpcEnvelope,
  type WorkerExitedEvent,
} from '../../host/control.ts'
import { compiledExecutable, pluginHostSubcommand } from '../executable.ts'
import { pluginError, type PluginError } from './errors.ts'

const HostInputJson = Schema.fromJsonString(HostInputEnvelope)
const HostOutputJson = Schema.fromJsonString(HostOutputEnvelope)
const encodeHostInput = Schema.encodeUnknownEffect(HostInputJson)
const decodeHostOutput = Schema.decodeUnknownEffect(HostOutputJson)

export type HostEvent =
  | Readonly<{ type: 'worker-exited'; event: WorkerExitedEvent }>
  | Readonly<{ type: 'stderr'; line: string }>
  | Readonly<{ type: 'exit'; code: number | null }>

interface WorkerQueues {
  readonly core: Queue.Dequeue<HostRpcEnvelope, Cause.Done>
  readonly plugin: Queue.Dequeue<HostRpcEnvelope, Cause.Done>
  readonly close: Effect.Effect<void>
}

export interface PluginHost {
  readonly events: Stream.Stream<HostEvent>
  readonly connect: (worker: string) => Effect.Effect<WorkerQueues>
  readonly sendControl: (control: CoreControl) => Effect.Effect<void, PluginError>
  readonly sendRpc: (
    worker: string,
    channel: RpcChannel,
    message: RpcWireMessage,
  ) => Effect.Effect<void, PluginError>
  readonly close: Effect.Effect<void>
}

const textEncoder = new TextEncoder()

const pumpLines = (
  input: Stream.Stream<Uint8Array, PlatformError.PlatformError>,
  emit: (line: string) => Effect.Effect<void>,
) =>
  input.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filter(line => line !== ''),
    Stream.runForEach(emit),
  )

export const spawnPluginHost = Effect.fn('Plugins.spawnHost')(function* (entrypoint: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const hostScope = yield* Scope.make()
  const command = compiledExecutable ? process.execPath : 'bun'
  const args = compiledExecutable ? [pluginHostSubcommand] : [entrypoint]
  const child = yield* ChildProcess.make(command, args, {
    stdin: { stream: 'pipe', endOnDone: false },
    stdout: 'pipe',
    stderr: 'pipe',
  }).pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    Scope.provide(hostScope),
    Effect.mapError(pluginError('Plugins.spawnHost')),
  )
  const events = yield* Queue.unbounded<HostEvent, Cause.Done>()
  const writeLock = yield* Semaphore.make(1)
  const workerQueues = new Map<
    string,
    {
      readonly core: Queue.Queue<HostRpcEnvelope, Cause.Done>
      readonly plugin: Queue.Queue<HostRpcEnvelope, Cause.Done>
    }
  >()

  const offerRpc = (envelope: HostRpcEnvelope) => {
    const queues = workerQueues.get(envelope.worker)
    if (queues === undefined) return
    Queue.offerUnsafe(envelope.channel === 'core' ? queues.core : queues.plugin, envelope)
  }

  const stdoutPump = pumpLines(child.stdout, line =>
    decodeHostOutput(line).pipe(
      Effect.map(output => {
        if (output.type === 'rpc') offerRpc(output)
        else Queue.offerUnsafe(events, { type: 'worker-exited', event: output })
      }),
      Effect.catch(cause =>
        Effect.sync(() => {
          Queue.offerUnsafe(events, {
            type: 'stderr',
            line: `invalid host output: ${cause.message}`,
          })
        }),
      ),
    ),
  ).pipe(
    Effect.catch(cause =>
      Effect.sync(() => {
        Queue.offerUnsafe(events, {
          type: 'stderr',
          line: `host stdout failed: ${cause.message}`,
        })
      }),
    ),
  )
  yield* stdoutPump.pipe(Effect.forkIn(hostScope))

  const stderrPump = pumpLines(child.stderr, line =>
    Effect.sync(() => Queue.offerUnsafe(events, { type: 'stderr', line })),
  ).pipe(Effect.ignore)
  yield* stderrPump.pipe(Effect.forkIn(hostScope))

  const exitWatch = Effect.gen(function* () {
    const code = yield* child.exitStatus.pipe(
      Effect.map(status => (status._tag === 'Exited' ? status.code : null)),
      Effect.orElseSucceed(() => null),
    )
    Queue.offerUnsafe(events, { type: 'exit', code })
    Queue.endUnsafe(events)
  })
  yield* exitWatch.pipe(Effect.forkIn(hostScope))

  const send = (envelope: HostInputEnvelope) =>
    writeLock.withPermit(
      Effect.gen(function* () {
        const line = yield* encodeHostInput(envelope).pipe(
          Effect.mapError(error => pluginError('Plugins.hostSend')(error)),
        )
        yield* Stream.run(Stream.make(textEncoder.encode(`${line}\n`)), child.stdin).pipe(
          Effect.mapError(pluginError('Plugins.hostSend')),
        )
      }),
    )

  return {
    events: Stream.fromQueue(events),
    connect: Effect.fn('Plugins.Host.connect')(function* (worker: string) {
      const core = yield* Queue.unbounded<HostRpcEnvelope, Cause.Done>()
      const plugin = yield* Queue.unbounded<HostRpcEnvelope, Cause.Done>()
      const record = { core, plugin }
      workerQueues.set(worker, record)
      return {
        core,
        plugin,
        close: Effect.gen(function* () {
          if (workerQueues.get(worker) === record) workerQueues.delete(worker)
          yield* Queue.shutdown(core)
          yield* Queue.shutdown(plugin)
        }),
      }
    }),
    sendControl: control => send({ type: 'control', control }),
    sendRpc: (worker, channel, message) => send({ type: 'rpc', worker, channel, message }),
    close: Scope.close(hostScope, Exit.void),
  } satisfies PluginHost
})

type CoreRpcClient = RpcClient.FromGroup<typeof CoreRpc, RpcClientError>

export interface WorkerEndpoint {
  readonly worker: string
  readonly client: CoreRpcClient
  readonly start: (bundlePath: string, dataDir: string) => Effect.Effect<void, PluginError>
  readonly stop: (timeoutMs: number) => Effect.Effect<void, PluginError>
  readonly terminate: Effect.Effect<void, PluginError>
  readonly serve: (handlers: PluginRpcHandlers) => Effect.Effect<void>
  readonly use: <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, E>
  readonly useStream: <A, E>(stream: Stream.Stream<A, E>) => Stream.Stream<A, E>
  readonly failAll: (message: string) => Effect.Effect<void>
  readonly inFlight: Effect.Effect<number>
}

export const openWorkerEndpoint = Effect.fn('Plugins.openWorkerEndpoint')(function* (
  worker: string,
  host: PluginHost,
) {
  const transport = yield* host.connect(worker)
  const endpointScope = yield* Scope.make()
  const closed = yield* Deferred.make<void>()
  const inFlightCount = yield* Ref.make(0)

  const connection = (channel: RpcChannel, queue: Queue.Dequeue<HostRpcEnvelope, Cause.Done>) =>
    ({
      incoming: Stream.fromQueue(queue).pipe(Stream.map(envelope => envelope.message)),
      send: (message: RpcWireMessage) => host.sendRpc(worker, channel, message).pipe(Effect.orDie),
      closed: Deferred.await(closed),
    }) satisfies RpcConnection

  const coreConnection = connection('core', transport.core)
  const pluginConnection = connection('plugin', transport.plugin)
  const rpcClientProtocol = yield* clientProtocol(pluginConnection).pipe(
    Scope.provide(endpointScope),
  )
  const rpcServerProtocol = yield* serverProtocol(coreConnection).pipe(Scope.provide(endpointScope))
  const client = yield* RpcClient.make(CoreRpc).pipe(
    Effect.provideService(RpcClient.Protocol, rpcClientProtocol),
    Scope.provide(endpointScope),
  )

  const increment = Ref.update(inFlightCount, count => count + 1)
  const decrement = Ref.update(inFlightCount, count => count - 1)

  return {
    worker,
    client,
    start: (bundlePath, dataDir) =>
      host.sendControl({ type: 'worker.start', worker, bundlePath, dataDir }),
    stop: timeoutMs => host.sendControl({ type: 'worker.stop', worker, timeoutMs }),
    terminate: host.sendControl({ type: 'worker.terminate', worker }),
    serve: handlers =>
      RpcServer.make(PluginRpc).pipe(
        Effect.provide(PluginRpc.toLayer(handlers)),
        Effect.provideService(RpcServer.Protocol, rpcServerProtocol),
        Scope.provide(endpointScope),
        Effect.forkIn(endpointScope),
        Effect.asVoid,
      ),
    use: effect => increment.pipe(Effect.andThen(effect), Effect.ensuring(decrement)),
    useStream: stream =>
      Stream.unwrap(Effect.as(increment, stream)).pipe(Stream.ensuring(decrement)),
    failAll: Effect.fn('Plugins.Endpoint.failAll')(function* () {
      yield* Deferred.succeed(closed, undefined)
      yield* transport.close
      yield* Scope.close(endpointScope, Exit.void)
    }),
    inFlight: Ref.get(inFlightCount),
  } satisfies WorkerEndpoint
})
