import { Cause, DateTime, Effect, Exit, Layer, Logger, Option, Tracer } from 'effect'
import { logFile } from '@blob-1/shared/logfile'
import { json } from '@blob-1/shared/encoding'

const nanosToIso = (nanos: bigint) =>
  DateTime.formatIso(DateTime.makeUnsafe(Number(nanos / 1_000_000n)))

const spanEntry = (
  span: Tracer.NativeSpan,
  endTime: bigint,
  exit: Exit.Exit<unknown, unknown>,
) => ({
  type: 'span',
  name: span.name,
  traceId: span.traceId,
  spanId: span.spanId,
  parentSpanId: Option.getOrUndefined(Option.map(span.parent, parent => parent.spanId)),
  start: nanosToIso(span.startTime),
  durationMs: Number(endTime - span.startTime) / 1e6,
  attributes: Object.fromEntries(span.attributes),
  exit: Exit.isSuccess(exit)
    ? 'success'
    : Cause.hasInterruptsOnly(exit.cause)
      ? 'interrupt'
      : 'failure',
  cause: Exit.isFailure(exit) ? Cause.pretty(exit.cause) : undefined,
})

export const loggingLayer = (dataDir: string) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const logs = yield* logFile(dataDir + '/logs/server.ndjson', (line: string) =>
        Effect.succeed(line),
      )
      const traces = yield* logFile(dataDir + '/logs/server.trace.ndjson', json)
      class FileSpan extends Tracer.NativeSpan {
        override end(endTime: bigint, exit: Exit.Exit<unknown, unknown>) {
          super.end(endTime, exit)
          if (this.name === 'sqlite' && Exit.isSuccess(exit)) return
          traces.write(spanEntry(this, endTime, exit))
        }
      }
      return Layer.mergeAll(
        Logger.layer([Logger.map(Logger.formatJson, line => logs.write(line))], {
          mergeWithExisting: true,
        }),
        Layer.succeed(Tracer.Tracer, Tracer.make({ span: options => new FileSpan(options) })),
      )
    }),
  )
