import * as NodeURL from 'node:url'

import { Schema } from 'effect'

import {
  WorkerRpcEnvelope,
  workerRpcEnvelope,
  type RpcChannel,
  type RpcWireMessage,
} from '@blob-1/plugin-protocol'
import {
  HostInputEnvelope,
  type WorkerExitedEvent,
  type WorkerExitedReason,
  type WorkerStartControl,
  type WorkerStopControl,
  type WorkerTerminateControl,
} from './control.ts'

const WorkerClose = Schema.Struct({ code: Schema.Natural })

const decodeCoreEnvelope = Schema.decodeUnknownSync(HostInputEnvelope)
const decodeWorkerEnvelope = Schema.decodeUnknownSync(WorkerRpcEnvelope)
const decodeWorkerClose = Schema.decodeUnknownSync(WorkerClose)

interface WorkerRecord {
  readonly id: string
  readonly worker: Worker
  state: 'running' | 'stopping' | 'terminating'
  closeReason?: WorkerExitedReason
  error?: string
}

const workers = new Map<string, WorkerRecord>()

const errorMessage = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

const logHostError = (message: string) => {
  process.stderr.write(`blob-1 plugin host: ${message}\n`)
}

const writeRpc = (worker: string, channel: RpcChannel, message: RpcWireMessage) => {
  process.stdout.write(`${JSON.stringify({ type: 'rpc', worker, channel, message })}\n`)
}

const writeWorkerExited = (frame: WorkerExitedEvent) => {
  process.stdout.write(`${JSON.stringify(frame)}\n`)
}

const postRpc = (record: WorkerRecord, channel: RpcChannel, message: RpcWireMessage) => {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Bun workers use structured cloning, not window message target origins.
  record.worker.postMessage([0, workerRpcEnvelope(channel, message)])
}

const workerErrorMessage = (message: string) => {
  const match = /^error:\s*(.+)$/mu.exec(message)
  return match?.[1] ?? message
}

const exitReason = (record: WorkerRecord, code: number) => {
  if (record.closeReason === 'terminated') return 'terminated'
  if (record.closeReason === 'error' || record.error !== undefined || code !== 0) return 'error'
  return record.closeReason ?? 'exited'
}

const workerExitedFrame = (record: WorkerRecord, code: number) => {
  const reason = exitReason(record, code)
  const error = reason === 'error' ? (record.error ?? `Worker exited with code ${code}`) : undefined
  if (error === undefined) {
    return { type: 'worker.exited', worker: record.id, reason } satisfies WorkerExitedEvent
  }
  return { type: 'worker.exited', worker: record.id, reason, error } satisfies WorkerExitedEvent
}

const reportExit = (record: WorkerRecord, code: number) => {
  workers.delete(record.id)
  writeWorkerExited(workerExitedFrame(record, code))
}

const terminateWorker = (record: WorkerRecord, reason: WorkerExitedReason) => {
  record.state = 'terminating'
  record.closeReason = reason
  record.worker.terminate()
}

const failWorker = (record: WorkerRecord, message: string) => {
  record.error ??= message
  terminateWorker(record, 'error')
}

const WorkerPlatformMessage = Schema.Union([
  Schema.Tuple([Schema.Literal(0)]),
  Schema.Tuple([Schema.Literal(1), Schema.Unknown]),
])
const decodeWorkerPlatformMessage = Schema.decodeUnknownResult(WorkerPlatformMessage)

const handleWorkerMessage = (record: WorkerRecord, data: typeof WorkerPlatformMessage.Type) => {
  if (data[0] === 0) return
  try {
    const envelope = decodeWorkerEnvelope(data[1])
    writeRpc(record.id, envelope.channel, envelope.message)
  } catch (cause) {
    failWorker(record, `Invalid plugin RPC envelope: ${errorMessage(cause)}`)
  }
}

const attachWorkerListeners = (record: WorkerRecord) => {
  record.worker.addEventListener('message', event => {
    const decoded = decodeWorkerPlatformMessage(event.data)
    if (decoded._tag === 'Failure') {
      failWorker(record, 'Worker sent a malformed platform message')
      return
    }
    handleWorkerMessage(record, decoded.success)
  })
  record.worker.addEventListener('messageerror', () => {
    failWorker(record, 'Worker sent a message that could not be cloned')
  })
  record.worker.addEventListener('error', event => {
    record.error ??= workerErrorMessage(event.message)
    terminateWorker(record, 'error')
  })
  record.worker.addEventListener('close', event => {
    reportExit(record, decodeWorkerClose(event).code)
  })
}

const startWorker = (control: WorkerStartControl) => {
  if (workers.has(control.worker)) {
    logHostError(`Ignoring duplicate worker.start for ${control.worker}`)
    return
  }

  const child = new Worker(NodeURL.pathToFileURL(control.bundlePath), {
    name: control.worker,
    argv: [control.dataDir],
  })
  const record: WorkerRecord = { id: control.worker, worker: child, state: 'running' }
  workers.set(record.id, record)
  attachWorkerListeners(record)
}

const stopWorker = (control: WorkerStopControl) => {
  const record = workers.get(control.worker)
  if (record === undefined || record.state !== 'running') return

  record.state = 'stopping'
  record.closeReason = 'stopped'
  postRpc(record, 'plugin', {
    _tag: 'Request',
    id: `host-shutdown-${record.id}`,
    tag: 'shutdown',
    payload: null,
    headers: [],
    discard: true,
  })
  void Bun.sleep(control.timeoutMs).then(() => {
    if (workers.get(record.id) !== record || record.state !== 'stopping') return
    terminateWorker(record, 'terminated')
  })
}

const terminateWorkerControl = (control: WorkerTerminateControl) => {
  const record = workers.get(control.worker)
  if (record === undefined) return
  terminateWorker(record, 'terminated')
}

const handleControl = (
  envelopeWorker: string,
  control: WorkerStartControl | WorkerStopControl | WorkerTerminateControl,
) => {
  if (control.worker !== envelopeWorker) {
    logHostError(
      `Ignoring ${control.type}: envelope worker ${envelopeWorker} does not match ${control.worker}`,
    )
    return
  }
  if (control.type === 'worker.start') startWorker(control)
  else if (control.type === 'worker.stop') stopWorker(control)
  else terminateWorkerControl(control)
}

const handleCoreEnvelope = (envelope: HostInputEnvelope) => {
  if (envelope.type === 'control') {
    handleControl(envelope.control.worker, envelope.control)
    return
  }
  const record = workers.get(envelope.worker)
  if (record === undefined) {
    logHostError(`Dropping RPC for missing worker ${envelope.worker}`)
    return
  }
  postRpc(record, envelope.channel, envelope.message)
}

const handleLine = (line: string) => {
  try {
    const input: unknown = JSON.parse(line)
    handleCoreEnvelope(decodeCoreEnvelope(input))
  } catch (cause) {
    logHostError(`Ignoring invalid input line: ${errorMessage(cause)}`)
  }
}

const terminateAllWorkers = () => {
  for (const record of workers.values()) {
    terminateWorker(record, 'terminated')
  }
  workers.clear()
}

const readInput = async () => {
  process.stdin.setEncoding('utf8')
  let buffer = ''
  for await (const chunk of process.stdin) {
    buffer += chunk
    let newline = buffer.indexOf('\n')
    while (newline !== -1) {
      const line = buffer.slice(0, newline).replace(/\r$/u, '')
      buffer = buffer.slice(newline + 1)
      if (line.trim() !== '') handleLine(line)
      newline = buffer.indexOf('\n')
    }
  }
  if (buffer.trim() !== '') handleLine(buffer.replace(/\r$/u, ''))
  terminateAllWorkers()
}

await readInput()
