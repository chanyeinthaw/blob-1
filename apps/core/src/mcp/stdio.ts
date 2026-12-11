import * as NodeBuffer from 'node:buffer'

import { getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import { BunServices } from '@effect/platform-bun'
import { Effect, Exit, Fiber, Queue, Result, Scope, Stream, type Cause } from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'

const STDERR_CAPTURE_CHARS = 16 * 1024
const SIGTERM_GRACE_MS = 250
const PUMP_DRAIN_MS = 100

export interface ProcessGroupStdioTransportOptions {
  readonly command: string
  readonly args?: ReadonlyArray<string>
  readonly env?: Readonly<Record<string, string>>
  readonly maxBufferSize?: number
}

const asError = (cause: unknown) => (cause instanceof Error ? cause : new Error(String(cause)))

const textEncoder = new TextEncoder()

export class ProcessGroupStdioTransport implements Transport {
  onclose?: () => void
  onerror?: (error: Error) => void
  onmessage?: (message: JSONRPCMessage) => void

  private child: ChildProcessSpawner.ChildProcessHandle | undefined
  private stdoutFiber: Fiber.Fiber<void, never> | undefined
  private stderrFiber: Fiber.Fiber<void, never> | undefined
  private stdinQueue: Queue.Queue<Uint8Array, Cause.Done> | undefined
  private processScope: Scope.Closeable | undefined
  private processScopeClosed = false
  private readonly readBuffer: ReadBuffer
  private stderrText = ''
  private exitDetail: string | undefined
  private processExited = false
  private started = false
  private closeStarted = false
  private closeNotified = false
  private killEscalated = false

  private readonly options: ProcessGroupStdioTransportOptions

  constructor(options: ProcessGroupStdioTransportOptions) {
    this.options = options
    this.readBuffer = new ReadBuffer(
      options.maxBufferSize === undefined ? {} : { maxBufferSize: options.maxBufferSize },
    )
  }

  get pid() {
    return this.child?.pid ?? null
  }

  get errorDetails() {
    const stderr = this.stderrText.trim()
    if (stderr !== '') return `stderr: ${stderr}`
    return this.exitDetail
  }

  async start() {
    if (this.started) {
      throw new Error('ProcessGroupStdioTransport already started')
    }
    this.started = true
    const env = { ...getDefaultEnvironment() }
    for (const [key, value] of Object.entries(this.options.env ?? {})) {
      if (key !== 'BLOB_1_APP_KEY') env[key] = value
    }

    const scope = Scope.makeUnsafe()
    this.processScope = scope
    // oxlint-disable-next-line typescript/no-this-alias -- Effect generators cannot close over this.
    const transport = this
    const startProcess = Effect.gen(function* () {
      const stdinQueue = yield* Queue.unbounded<Uint8Array, Cause.Done>()
      const handle = yield* ChildProcess.make(
        transport.options.command,
        [...(transport.options.args ?? [])],
        {
          env,
          stdin: Stream.fromQueue(stdinQueue),
          stdout: 'pipe',
          stderr: 'pipe',
          detached: true,
          killSignal: 'SIGKILL',
        },
      )
      transport.stdinQueue = stdinQueue
      transport.child = handle
      transport.stdoutFiber = yield* transport.pumpStdout(handle).pipe(Effect.forkDetach)
      transport.stderrFiber = yield* transport.pumpStderr(handle).pipe(Effect.forkDetach)
      yield* transport.watchExit(handle).pipe(Effect.forkDetach)
    }).pipe(Scope.provide(scope), Effect.provide(BunServices.layer))

    try {
      await Effect.runPromise(startProcess)
    } catch (cause) {
      await this.closeProcessScope()
      throw cause
    }
  }

  async close() {
    const child = this.child
    this.closeStarted = true
    if (child === undefined) {
      await this.closeProcessScope()
      this.finishClose()
      return
    }
    this.child = undefined
    const stdinQueue = this.stdinQueue
    if (stdinQueue !== undefined) Queue.endUnsafe(stdinQueue)
    await Effect.runPromise(
      child.kill({ killSignal: 'SIGTERM', forceKillAfter: SIGTERM_GRACE_MS }).pipe(Effect.ignore),
    )
    const pumps = [this.stdoutFiber, this.stderrFiber].filter(pump => pump !== undefined)
    await Effect.runPromise(
      Effect.forEach(
        pumps,
        pump =>
          Fiber.join(pump).pipe(
            Effect.ignore,
            Effect.timeoutOrElse({
              duration: PUMP_DRAIN_MS,
              orElse: () => Effect.void,
            }),
          ),
        { concurrency: 'unbounded' },
      ),
    )
    await this.closeProcessScope()
    this.finishClose()
  }

  async send(message: JSONRPCMessage) {
    const child = this.child
    const queue = this.stdinQueue
    if (child === undefined || queue === undefined || this.processExited) {
      throw new Error('Not connected')
    }
    await Effect.runPromise(Queue.offer(queue, textEncoder.encode(serializeMessage(message))))
  }

  private closeProcessScope() {
    const scope = this.processScope
    if (scope === undefined || this.processScopeClosed) return Promise.resolve()
    this.processScopeClosed = true
    return Effect.runPromise(Scope.close(scope, Exit.void)).catch(() => undefined)
  }

  private noteExit(result: Result.Result<ChildProcessSpawner.ExitStatus, unknown>) {
    this.processExited = true
    const parts: Array<string> = []
    if (Result.isSuccess(result)) {
      if (result.success._tag === 'Exited') parts.push(`exit code ${result.success.code}`)
      else parts.push(`signal ${result.success.signal}`)
    } else {
      parts.push(asError(result.failure).message)
    }
    if (!this.closeStarted && parts.length > 0) {
      this.exitDetail = `process exited with ${parts.join(', ')}`
    }
  }

  private watchExit(handle: ChildProcessSpawner.ChildProcessHandle) {
    // oxlint-disable-next-line typescript/no-this-alias -- Effect generators cannot close over this.
    const transport = this
    return Effect.gen(function* () {
      const result = yield* handle.exitStatus.pipe(Effect.result)
      transport.noteExit(result)
      if (!transport.closeStarted && !transport.killEscalated) {
        transport.killEscalated = true
        yield* handle.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore)
      }
      transport.finishClose()
      void transport.closeProcessScope()
    })
  }

  private finishClose() {
    if (this.closeNotified) return
    this.closeNotified = true
    this.readBuffer.clear()
    this.onclose?.()
  }

  private processReadBuffer() {
    for (;;) {
      try {
        const message = this.readBuffer.readMessage()
        if (message === null) break
        this.onmessage?.(message)
      } catch (error) {
        this.onerror?.(asError(error))
      }
    }
  }

  private pumpStdout(handle: ChildProcessSpawner.ChildProcessHandle) {
    // oxlint-disable-next-line typescript/no-this-alias -- Effect generators cannot close over this.
    const transport = this
    return handle.stdout.pipe(
      Stream.runForEach(chunk =>
        Effect.sync(() => {
          try {
            transport.readBuffer.append(NodeBuffer.Buffer.from(chunk))
            transport.processReadBuffer()
          } catch (error) {
            transport.onerror?.(asError(error))
            void transport.close()
          }
        }),
      ),
      Effect.catch(cause =>
        Effect.sync(() => {
          if (!transport.closeStarted) transport.onerror?.(asError(cause))
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          if (!transport.closeStarted && !transport.processExited) void transport.close()
        }),
      ),
    )
  }

  private pumpStderr(handle: ChildProcessSpawner.ChildProcessHandle) {
    // oxlint-disable-next-line typescript/no-this-alias -- Effect generators cannot close over this.
    const transport = this
    const decoder = new TextDecoder()
    const collect = handle.stderr.pipe(
      Stream.runForEach(chunk =>
        Effect.sync(() => {
          if (transport.stderrText.length < STDERR_CAPTURE_CHARS) {
            transport.stderrText += decoder.decode(chunk, { stream: true })
            if (transport.stderrText.length > STDERR_CAPTURE_CHARS) {
              transport.stderrText = transport.stderrText.slice(0, STDERR_CAPTURE_CHARS)
            }
          }
        }),
      ),
    )
    return Effect.gen(function* () {
      const result = yield* collect.pipe(Effect.result)
      if (Result.isSuccess(result)) transport.stderrText += decoder.decode()
    }).pipe(Effect.ignore)
  }
}
