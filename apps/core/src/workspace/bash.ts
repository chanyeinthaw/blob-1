import { BunServices } from '@effect/platform-bun'
import { Clock, Duration, Effect, Fiber, Option, Ref, Schema, Stream } from 'effect'
import { ChildProcess } from 'effect/process'

import type { Tool, ToolContext, ToolOutput } from '../toolkit/Tool.ts'
import { decodeToolArguments, invalid, ioError, Output } from './internal.ts'

const MAX_TIMEOUT_SECS = 2_147_483.647
const EXIT_STDIO_GRACE_MS = 100

const BashInput = Schema.Struct({
  command: Schema.String,
  timeout: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
})

interface ExitStatus {
  readonly exitCode: number
  readonly elapsedSeconds: number
}

interface BashProcessResult {
  readonly body: string
  readonly exitCode: number
  readonly timedOut: boolean
  readonly exitedBeforeTimeout: number | undefined
}

const drainOutput = (pump: Fiber.Fiber<void, never>) =>
  Fiber.join(pump).pipe(
    Effect.ignore,
    Effect.timeoutOrElse({
      duration: EXIT_STDIO_GRACE_MS,
      orElse: () => Effect.void,
    }),
  )

const runBashProcess = Effect.fn('Workspace.runBashProcess')(
  function* (command: string, cwd: string, timeout: number | undefined) {
    const started = yield* Clock.monotonicTimeNanos
    const output = new Output()
    const handle = yield* ChildProcess.make(
      'bash',
      ['-c', 'exec bash -c "$1" 2>&1', 'bash', command],
      {
        cwd,
        env: { BLOB_1_APP_KEY: undefined },
        extendEnv: true,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'ignore',
        detached: true,
        killSignal: 'SIGKILL',
      },
    )
    const pump = yield* handle.stdout.pipe(
      Stream.runForEach(chunk => Effect.sync(() => output.push(chunk))),
      Effect.ignore,
      Effect.forkChild,
    )
    const statusRef = yield* Ref.make<Option.Option<ExitStatus>>(Option.none())
    const recordExit = Effect.gen(function* () {
      const status = yield* handle.exitStatus
      const ended = yield* Clock.monotonicTimeNanos
      yield* Ref.set(
        statusRef,
        Option.some({
          exitCode: status._tag === 'Exited' ? status.code : 1,
          elapsedSeconds: Number(ended - started) / 1_000_000_000,
        }),
      )
      yield* drainOutput(pump)
    })

    let timedOut = false
    if (timeout === undefined) {
      yield* recordExit
    } else {
      timedOut = yield* recordExit.pipe(
        Effect.as(false),
        Effect.timeoutOrElse({
          duration: Duration.seconds(timeout),
          orElse: () => Effect.succeed(true),
        }),
      )
      if (timedOut) {
        yield* handle.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore)
        yield* drainOutput(pump)
      }
    }

    const status = yield* Ref.get(statusRef)
    const result: BashProcessResult = {
      body: output.render(),
      exitCode: Option.match(status, {
        onNone: () => 1,
        onSome: exit => exit.exitCode,
      }),
      timedOut,
      exitedBeforeTimeout: timedOut
        ? Option.match(status, {
            onNone: () => undefined,
            onSome: exit => exit.elapsedSeconds,
          })
        : undefined,
    }
    return result
  },
  Effect.scoped,
  Effect.mapError(ioError),
)

const run = Effect.fn('Workspace.bash.run')(function* (args: string, context: ToolContext) {
  const input = yield* decodeToolArguments('bash', BashInput, args)
  const timeout = input.timeout ?? undefined
  if (timeout !== undefined && timeout <= 0) {
    return yield* invalid('Invalid timeout: must be a finite number of seconds')
  }
  if (timeout !== undefined && timeout > MAX_TIMEOUT_SECS) {
    return yield* invalid('Invalid timeout: maximum is 2147483.647 seconds')
  }

  const result = yield* runBashProcess(input.command, context.workspace, timeout)

  if (result.timedOut) {
    let message = `Command timed out after ${String(timeout)} seconds`
    if (result.exitedBeforeTimeout !== undefined) {
      message += `. The shell exited with code ${result.exitCode} after ${result.exitedBeforeTimeout.toFixed(1)} seconds, but background processes it started kept writing output until the timeout.`
    }
    return {
      content: result.body === '' ? message : `${result.body}\n\n${message}`,
    }
  }

  let content = result.body === '' ? '(no output)' : result.body
  if (result.exitCode !== 0) {
    content += `\n\nCommand exited with code ${result.exitCode}`
  }
  const output: ToolOutput = { content }
  return output
}, Effect.provide(BunServices.layer))

export const bashTool: Tool = {
  spec: {
    name: 'bash',
    description:
      'Execute a bash command in the workspace directory. Returns stdout and stderr. Output is truncated to last 2000 lines or 50KB (whichever is hit first). Optionally provide a timeout in seconds.',
    inputSchema:
      '{"type":"object","required":["command"],"properties":{"command":{"type":"string","description":"Shell command to execute"},"timeout":{"type":"number","description":"Timeout in seconds (optional, no default timeout)"}}}',
  },
  scopes: ['task'],
  run,
}
