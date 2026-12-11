import { Deferred, Effect, Queue, Schema, Stream } from 'effect'
import { WorkerRunner } from 'effect/workers'

import type { FromClientEncoded, FromServerEncoded } from 'effect/rpc/RpcMessage'

import {
  workerRpcEnvelope,
  WorkerRpcEnvelope,
  type RpcConnection,
  type RpcWireMessage,
} from './protocol/index.ts'

const decodeEnvelope = Schema.decodeUnknownEffect(WorkerRpcEnvelope)

export const startWorkerTransport = Effect.gen(function* () {
  const platform = yield* WorkerRunner.WorkerRunnerPlatform
  const runner = yield* platform.start<object, unknown>()
  const coreMessages = yield* Queue.unbounded<RpcWireMessage>()
  const pluginMessages = yield* Queue.unbounded<RpcWireMessage>()
  const closed = yield* Deferred.make<void>()

  const transport = yield* runner
    .run((_port, message) =>
      Effect.gen(function* () {
        const envelope = yield* decodeEnvelope(message)
        yield* Queue.offer(
          envelope.channel === 'core' ? coreMessages : pluginMessages,
          envelope.message,
        )
      }),
    )
    .pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          yield* Queue.shutdown(coreMessages)
          yield* Queue.shutdown(pluginMessages)
          yield* Deferred.succeed(closed, undefined)
        }),
      ),
      Effect.forkScoped,
    )

  const connection = (channel: 'core' | 'plugin', messages: Queue.Dequeue<RpcWireMessage>) =>
    ({
      incoming: Stream.fromQueue(messages),
      send: (message: FromClientEncoded | FromServerEncoded) =>
        runner.send(0, workerRpcEnvelope(channel, message)),
      closed: Deferred.await(closed),
    }) satisfies RpcConnection

  return {
    transport,
    core: connection('core', coreMessages),
    plugin: connection('plugin', pluginMessages),
  }
})
