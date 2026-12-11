import { BunServices } from '@effect/platform-bun'
import {
  Deferred,
  Duration,
  Effect,
  Fiber,
  PlatformError,
  Predicate,
  Queue,
  Schema,
  Scope,
  Stream,
  type Cause,
} from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'

const MONITOR_LINE_CAP = 4 * 1024
const MONITOR_TRUNCATED = '… [truncated]'
const STDERR_TAIL_LINES = 20
const EXIT_STDIO_GRACE_MS = 100
const STOP_KILL_GRACE_MS = 2_000

class ProcessError extends Schema.TaggedError<ProcessError, { readonly brand: unique symbol }>()(
  'ProcessError',
  {
    operation: Schema.String,
    message: Schema.String,
  },
) {}

export type MonitorProcessEvent =
  | Readonly<{ type: 'line'; line: string }>
  | Readonly<{ type: 'exit'; code: number | null; stderrTail: string }>

export interface MonitorProcess {
  readonly events: Stream.Stream<MonitorProcessEvent>
  readonly exited: Effect.Effect<void>
  readonly stop: Effect.Effect<void>
  readonly kill: Effect.Effect<void>
}

interface LineDecoderState {
  readonly pending: Array<number>
  skipping: boolean
  truncated: boolean
}

const makeLineDecoder = () => {
  const utf8 = new TextDecoder()
  const state: LineDecoderState = { pending: [], skipping: false, truncated: false }

  const segment = (bytes: Uint8Array) => {
    if (state.skipping) return
    const capacity = MONITOR_LINE_CAP - state.pending.length
    if (bytes.length > capacity) {
      for (const byte of bytes.subarray(0, capacity)) state.pending.push(byte)
      state.skipping = true
      state.truncated = true
    } else {
      for (const byte of bytes) state.pending.push(byte)
    }
  }

  const finishLine = () => {
    const pending = state.pending.splice(0)
    if (pending.at(-1) === 13) pending.pop()
    let line = utf8.decode(Uint8Array.from(pending))
    if (state.truncated) line += MONITOR_TRUNCATED
    state.skipping = false
    state.truncated = false
    return line
  }

  return {
    feed(chunk: Uint8Array) {
      const lines: Array<string> = []
      let start = 0
      for (let index = 0; index < chunk.length; index += 1) {
        if (chunk[index] !== 10) continue
        segment(chunk.subarray(start, index))
        lines.push(finishLine())
        start = index + 1
      }
      segment(chunk.subarray(start))
      return lines
    },
    finish() {
      if (state.pending.length === 0 && !state.truncated) return undefined
      return finishLine()
    },
  }
}

const pushStderrTail = (tail: Array<string>, line: string) => {
  if (tail.length === STDERR_TAIL_LINES) tail.shift()
  tail.push(line)
}

const pumpLines = Effect.fnUntraced(function* (
  input: Stream.Stream<Uint8Array, PlatformError.PlatformError>,
  onLine: (line: string) => void,
) {
  const decoder = makeLineDecoder()
  yield* input.pipe(
    Stream.runForEach(chunk =>
      Effect.sync(() => {
        for (const line of decoder.feed(chunk)) onLine(line)
      }),
    ),
    Effect.ignore,
  )
  const line = decoder.finish()
  if (line !== undefined) onLine(line)
})

const SIGNAL_EXIT_CODES = new Map([
  ['SIGHUP', 129],
  ['SIGINT', 130],
  ['SIGQUIT', 131],
  ['SIGILL', 132],
  ['SIGTRAP', 133],
  ['SIGABRT', 134],
  ['SIGBUS', 135],
  ['SIGFPE', 136],
  ['SIGKILL', 137],
  ['SIGUSR1', 138],
  ['SIGSEGV', 139],
  ['SIGUSR2', 140],
  ['SIGPIPE', 141],
  ['SIGALRM', 142],
  ['SIGTERM', 143],
])

const signalExitCode = (signal: string) => SIGNAL_EXIT_CODES.get(signal) ?? null

const exitCode = (status: ChildProcessSpawner.ExitStatus) =>
  status._tag === 'Exited' ? status.code : signalExitCode(status.signal)

const errorMessage = (cause: unknown) =>
  cause instanceof Error
    ? cause.message
    : Predicate.isObject(cause) && 'message' in cause && Predicate.isString(cause.message)
      ? cause.message
      : String(cause)

const joinPump = (pump: Fiber.Fiber<void, never>) =>
  Fiber.join(pump).pipe(
    Effect.ignore,
    Effect.timeoutOrElse({
      duration: EXIT_STDIO_GRACE_MS,
      orElse: () => Effect.void,
    }),
  )

export const spawnMonitor = Effect.fn('Jobs.spawnMonitor')(function* (
  command: string,
  workspace: string,
) {
  const scope = yield* Scope.Scope
  const handle = yield* ChildProcess.make('bash', ['-c', command], {
    cwd: workspace,
    env: { BLOB_1_APP_KEY: undefined },
    extendEnv: true,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    detached: true,
    killSignal: 'SIGKILL',
  }).pipe(
    Effect.mapError(
      cause =>
        new ProcessError({
          operation: 'spawnMonitor',
          message: errorMessage(cause),
        }),
    ),
  )

  const queue = yield* Queue.unbounded<MonitorProcessEvent, Cause.Done>()
  const exited = Deferred.makeUnsafe<void>()
  let stopped = false
  const stderrTail: Array<string> = []

  const supervise = Effect.gen(function* () {
    const stdoutPump = yield* pumpLines(handle.stdout, line => {
      Queue.offerUnsafe(queue, { type: 'line', line })
    }).pipe(Effect.forkChild)
    const stderrPump = yield* pumpLines(handle.stderr, line => {
      pushStderrTail(stderrTail, line)
    }).pipe(Effect.forkChild)

    const status = yield* handle.exitStatus.pipe(Effect.result)
    if (status._tag === 'Success') {
      yield* joinPump(stdoutPump)
      yield* joinPump(stderrPump)
    }
    yield* Fiber.interrupt(stdoutPump)
    yield* Fiber.interrupt(stderrPump)
    yield* handle.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore)
    Queue.offerUnsafe(queue, {
      type: 'exit',
      code: stopped || status._tag !== 'Success' ? null : exitCode(status.success),
      stderrTail: stderrTail.join('\n'),
    })
    Queue.endUnsafe(queue)
    Deferred.doneUnsafe(exited, Effect.void)
  })
  yield* supervise.pipe(Effect.forkIn(scope))

  const stop = Effect.gen(function* () {
    if (stopped) return
    stopped = true
    Queue.shutdownUnsafe(queue)
    yield* handle
      .kill({ killSignal: 'SIGTERM', forceKillAfter: Duration.millis(STOP_KILL_GRACE_MS) })
      .pipe(Effect.ignore, Effect.forkDetach)
  })

  const kill = Effect.gen(function* () {
    stopped = true
    Queue.shutdownUnsafe(queue)
    yield* handle.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore)
  })

  return {
    events: Stream.fromQueue(queue),
    exited: Deferred.await(exited),
    stop,
    kill,
  }
}, Effect.provide(BunServices.layer))
