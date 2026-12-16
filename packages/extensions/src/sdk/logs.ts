import { Config, Effect, Logger, Option, Queue, Stream } from 'effect'
import { isThreadEnvironment, type Channel } from './transport.ts'

export const sessionLoggers = Effect.fn('ExtensionSdk.sessionLoggers')(function* (
  channel: Channel,
) {
  const lines = yield* Queue.unbounded<string>()
  yield* Stream.fromQueue(lines).pipe(
    Stream.runForEach(line => channel.send({ type: 'log', line }).pipe(Effect.ignore)),
    Effect.forkScoped,
  )
  const toCore = Logger.map(Logger.formatJson, line => {
    Queue.offerUnsafe(lines, line)
  })
  const managed =
    isThreadEnvironment() || Option.isSome(yield* Config.option(Config.String('BLOB_EXTENSION_ID')))
  return managed ? new Set([toCore]) : new Set([...(yield* Logger.CurrentLoggers), toCore])
})
