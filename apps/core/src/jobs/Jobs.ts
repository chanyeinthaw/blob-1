import { Clock, Context, Effect, Layer, Ref, Result, Schema, Scope, Stream } from 'effect'

import { JobEvents, type JobEvent } from './events.ts'
import { spawnMonitor, type MonitorProcess, type MonitorProcessEvent } from './process.ts'

const JOB_LIFETIME_MS = 60 * 60 * 1000
const NOISE_WINDOW_MS = 60 * 1000
const NOISE_LIMIT = 30
const OUTPUT_TAIL_LINES = 20

class JobError extends Schema.TaggedError<JobError, { readonly brand: unique symbol }>()(
  'JobError',
  {
    message: Schema.String,
  },
) {}

interface JobStart {
  readonly command: string
  readonly description: string
  readonly stream?: boolean
}

export interface JobToolSpec {
  readonly name: string
  readonly description: string
  readonly inputSchema: string
}

export const jobToolSpecs: ReadonlyArray<JobToolSpec> = [
  {
    name: 'job',
    description:
      'Run a shell command in the background in the working directory; returns its job id at once. By default you hear back once, when it exits, with the exit code and the last lines of its output. Set stream to true to watch something live instead: then every stdout line wakes you as an event, so the command must decide what is worth a line. Filter with grep --line-buffered, aggregate with awk per interval, or poll with while sleep N; do ...; done and print only on change or threshold. Use line-buffered output, or lines arrive only at exit. A streaming job is stopped if it prints more than 30 lines a minute. Every job stops after 1 hour; start it again if still needed. Stop jobs you no longer need with stop_job. Use tasks for work that needs reasoning or tools; use jobs to run or watch commands.',
    inputSchema:
      '{"type":"object","properties":{"command":{"type":"string","description":"Shell command to run in the background"},"description":{"type":"string","description":"What this job does or watches for"},"stream":{"type":"boolean","description":"Wake on every stdout line instead of once at exit"}},"required":["command","description"]}',
  },
  {
    name: 'jobs',
    description:
      'List running jobs with id, description, command, whether they stream, age, and lines delivered.',
    inputSchema: '{"type":"object","properties":{}}',
  },
  {
    name: 'stop_job',
    description: 'Stop a running job by id.',
    inputSchema: '{"type":"object","properties":{"id":{"type":"string"}},"required":["id"]}',
  },
]

export interface JobsConfig {
  readonly agentId: string
  readonly workspace: string
  readonly lifetimeMs?: number
}

export interface JobsService {
  readonly start: (input: JobStart) => Effect.Effect<string, JobError>
  readonly list: Effect.Effect<string>
  readonly stop: (id: string) => Effect.Effect<string, JobError>
  readonly execute: (name: string, argumentsJson: string) => Effect.Effect<string, JobError>
  readonly shutdown: Effect.Effect<void>
  readonly hasRunning: Effect.Effect<boolean>
}

export class Jobs extends Context.Service<Jobs, JobsService>()('@blob-1/core/jobs/Jobs') {
  static readonly layer = (config: JobsConfig) => Layer.effect(Jobs, makeJobs(config))
}

interface RunningJob {
  readonly description: string
  readonly command: string
  readonly stream: boolean
  readonly outputTail: ReadonlyArray<string>
  readonly started: number
  readonly lines: number
  readonly process: MonitorProcess | undefined
}

interface JobsState {
  readonly next: number
  readonly running: ReadonlyMap<string, RunningJob>
}

const StartArguments = Schema.Struct({
  command: Schema.String,
  description: Schema.String,
  stream: Schema.optionalKey(Schema.Boolean),
})

const IdArguments = Schema.Struct({
  id: Schema.String,
})

const decodeStartArguments = Schema.decodeUnknownEffect(Schema.fromJsonString(StartArguments))
const decodeIdArguments = Schema.decodeUnknownEffect(Schema.fromJsonString(IdArguments))
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

const escapeDefault = (text: string) => {
  let escaped = ''
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0
    if (character === '\t') escaped += '\\t'
    else if (character === '\r') escaped += '\\r'
    else if (character === '\n') escaped += '\\n'
    else if (character === "'") escaped += "\\'"
    else if (character === '"') escaped += '\\"'
    else if (character === '\\') escaped += '\\\\'
    else if (code >= 0x20 && code <= 0x7e) escaped += character
    else escaped += `\\u{${code.toString(16)}}`
  }
  return escaped
}

const monotonicMillis = Clock.monotonicTimeNanos.pipe(
  Effect.map(nanos => Number(nanos) / 1_000_000),
)

const age = (started: number, now: number) => {
  const seconds = Math.max(0, Math.floor((now - started) / 1000))
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`
  return `${seconds}s`
}

const withOutput = (message: string, outputTail: ReadonlyArray<string>) => {
  if (outputTail.length === 0) return message
  return `${message}\noutput tail:\n${outputTail.join('\n')}`
}

const exitEvent = (code: number | null, outputTail: ReadonlyArray<string>, stderrTail: string) => {
  const event = withOutput(code === null ? '[killed]' : `[exit ${code}]`, outputTail)
  const stderr = stderrTail.trimEnd()
  return code !== null && code !== 0 && stderr !== '' ? `${event}\nstderr tail:\n${stderr}` : event
}

const keepOutput = (tail: ReadonlyArray<string>, line: string) => {
  const next = tail.length === OUTPUT_TAIL_LINES ? tail.slice(1) : [...tail]
  next.push(line)
  return next
}

const makeJobs = Effect.fn('Jobs.makeJobs')(function* (config: JobsConfig) {
  const jobEvents = yield* JobEvents
  const scope = yield* Scope.Scope
  const lifetimeMs = config.lifetimeMs ?? JOB_LIFETIME_MS
  const state = yield* Ref.make<JobsState>({
    next: 0,
    running: new Map<string, RunningJob>(),
  })
  const processes = yield* Ref.make<ReadonlyMap<string, MonitorProcess>>(new Map())

  const takeJob = (id: string) =>
    Ref.modify(state, current => {
      const job = current.running.get(id)
      if (job === undefined) return [undefined, current] as const
      const running = new Map(current.running)
      running.delete(id)
      return [job, { ...current, running }] as const
    })

  const updateJob = (id: string, update: (job: RunningJob) => RunningJob) =>
    Ref.update(state, current => {
      const job = current.running.get(id)
      if (job === undefined) return current
      const running = new Map(current.running)
      running.set(id, update(job))
      return { ...current, running }
    })

  const drainJobs = Ref.modify(state, current => {
    const jobs = [...current.running.values()]
    return [jobs, { ...current, running: new Map<string, RunningJob>() }] as const
  })

  const emitJobEvent = Effect.fnUntraced(function* (event: JobEvent) {
    const emitted = yield* jobEvents.emit(event).pipe(Effect.result)
    if (Result.isFailure(emitted)) {
      yield* Effect.logWarning(
        `job ${event.jobId} event could not be queued: ${emitted.failure.message}`,
      )
      return false
    }
    return true
  })

  const emitExit = (id: string, text: string, code: number | null) =>
    emitJobEvent({ agentId: config.agentId, jobId: id, kind: 'exit', text, code })

  const handleProcessEvent = Effect.fnUntraced(function* (
    id: string,
    process: MonitorProcess,
    stream: boolean,
    recent: Array<number>,
    event: MonitorProcessEvent,
  ) {
    if (event.type === 'exit') {
      const job = yield* takeJob(id)
      if (job !== undefined) {
        yield* emitExit(id, exitEvent(event.code, job.outputTail, event.stderrTail), event.code)
      }
      return false
    }

    const running = yield* Ref.get(state)
    if (!running.running.has(id)) return false

    if (!stream) {
      yield* updateJob(id, job => ({
        ...job,
        outputTail: keepOutput(job.outputTail, event.line),
        lines: job.lines + 1,
      }))
      return true
    }

    const now = yield* monotonicMillis
    while (recent.length > 0) {
      const first = recent[0]
      if (first === undefined || now - first < NOISE_WINDOW_MS) break
      recent.shift()
    }
    recent.push(now)
    if (recent.length > NOISE_LIMIT) {
      const job = yield* takeJob(id)
      if (job !== undefined) {
        yield* process.stop
        yield* emitExit(
          id,
          '[stopped: too noisy] more than 30 lines in 60 seconds; rewrite it with a tighter filter (grep --line-buffered, awk aggregation, or print only on change/threshold)',
          null,
        )
      }
      return false
    }

    const emitted = yield* emitJobEvent({
      agentId: config.agentId,
      jobId: id,
      kind: 'line',
      text: event.line,
    })
    if (emitted) {
      yield* updateJob(id, job => ({ ...job, lines: job.lines + 1 }))
    }
    return true
  })

  const runJob = Effect.fnUntraced(function* (
    id: string,
    process: MonitorProcess,
    stream: boolean,
  ) {
    const recent: Array<number> = []
    const consume = process.events.pipe(
      Stream.mapEffect(event => handleProcessEvent(id, process, stream, recent, event)),
      Stream.takeWhile(running => running),
      Stream.runDrain,
      Effect.as('process' as const),
    )
    const winner = yield* consume.pipe(
      Effect.timeoutOrElse({
        duration: lifetimeMs,
        orElse: () => Effect.succeed('expired' as const),
      }),
    )
    if (winner !== 'expired') return
    const job = yield* takeJob(id)
    if (job === undefined) return
    yield* process.stop
    yield* emitExit(
      id,
      withOutput(`[expired after 1h] command: ${escapeDefault(job.command)}`, job.outputTail),
      null,
    )
  })

  const start = Effect.fn('Jobs.start')(function* (input: JobStart) {
    if (input.command.trim() === '') {
      return yield* new JobError({ message: 'job command must not be blank' })
    }
    if (input.description.trim() === '') {
      return yield* new JobError({ message: 'job description must not be blank' })
    }

    const stream = input.stream ?? false
    const started = yield* monotonicMillis
    const id = yield* Ref.modify(state, current => {
      const next = current.next + 1
      const jobId = `job-${next}`
      const running = new Map(current.running)
      running.set(jobId, {
        description: input.description,
        command: input.command,
        stream,
        outputTail: [],
        started,
        lines: 0,
        process: undefined,
      })
      return [jobId, { next, running }] as const
    })

    const spawned = yield* spawnMonitor(input.command, config.workspace).pipe(
      Scope.provide(scope),
      Effect.result,
    )
    if (Result.isFailure(spawned)) {
      yield* takeJob(id)
      return yield* new JobError({ message: spawned.failure.message })
    }
    const process = spawned.success

    yield* Ref.update(processes, current => new Map(current).set(id, process))
    const attached = yield* Ref.modify(state, current => {
      const job = current.running.get(id)
      if (job === undefined) return [false, current] as const
      const running = new Map(current.running)
      running.set(id, { ...job, process })
      return [true, { ...current, running }] as const
    })
    if (!attached) {
      yield* process.stop
      return yield* new JobError({ message: 'job stopped during startup' })
    }

    yield* Effect.gen(function* () {
      yield* process.exited
      yield* Ref.update(processes, current => {
        if (current.get(id) !== process) return current
        const next = new Map(current)
        next.delete(id)
        return next
      })
    }).pipe(Effect.forkIn(scope))
    yield* runJob(id, process, stream).pipe(Effect.forkIn(scope))
    return id
  })

  const list = Effect.fn('Jobs.list')(function* () {
    const current = yield* Ref.get(state)
    if (current.running.size === 0) return 'no jobs'
    const now = yield* monotonicMillis
    return [...current.running.entries()]
      .toSorted(([, left], [, right]) => left.started - right.started)
      .map(
        ([id, job]) =>
          `${id}  ${job.stream ? 'streaming' : 'at exit'}  age ${age(job.started, now)}  lines ${job.lines}  description: ${escapeDefault(job.description)}  command: ${escapeDefault(job.command)}`,
      )
      .join('\n')
  })

  const stop = Effect.fn('Jobs.stop')(function* (id: string) {
    const job = yield* takeJob(id)
    if (job === undefined) return yield* new JobError({ message: 'job not found' })
    if (job.process !== undefined) yield* job.process.stop
    return withOutput(`stopped ${id}`, job.outputTail)
  })

  const drainAndStop = Effect.gen(function* () {
    const jobs = yield* drainJobs
    for (const job of jobs) {
      if (job.process !== undefined) yield* job.process.stop
    }
  })

  const execute = Effect.fn('Jobs.execute')(function* (name: string, argumentsJson: string) {
    if (name === 'job') {
      const input = yield* decodeStartArguments(argumentsJson).pipe(
        Effect.mapError(error => new JobError({ message: error.message })),
      )
      return yield* start(input)
    }
    if (name === 'jobs') {
      yield* decodeJson(argumentsJson).pipe(
        Effect.mapError(error => new JobError({ message: error.message })),
      )
      return yield* list()
    }
    if (name === 'stop_job') {
      const input = yield* decodeIdArguments(argumentsJson).pipe(
        Effect.mapError(error => new JobError({ message: error.message })),
      )
      return yield* stop(input.id)
    }
    return yield* new JobError({ message: 'unknown job tool' })
  })

  const shutdown = Effect.fn('Jobs.shutdown')(function* () {
    yield* drainAndStop
  })

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      yield* drainJobs
      const running = yield* Ref.get(processes)
      for (const process of running.values()) yield* process.kill
    }),
  )

  return Jobs.of({
    start,
    list: list(),
    stop,
    execute,
    shutdown: shutdown(),
    hasRunning: Ref.get(state).pipe(Effect.map(current => current.running.size > 0)),
  })
})
