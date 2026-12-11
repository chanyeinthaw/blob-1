/* oxlint-disable eslint/complexity, anti-slop/no-unknown-parameters, anti-slop/no-conditional-empty-object-spread, unicorn/consistent-function-scoping, unicorn/no-array-sort -- Direct Rust task-supervisor port; these branches deliberately mirror the reference. */
import {
  Cause,
  Clock,
  Context,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Queue,
  Random,
  Ref,
  Result,
  Schema,
} from 'effect'

import type { Meta, ReportStatus } from '../memory/types.ts'
import { McpTools } from '../mcp/index.ts'
import { Skills } from '../skills/index.ts'
import { TaskSessions, type TaskStep } from '../tasks/index.ts'
import type { TurnOrigin } from '../toolkit/Tool.ts'
import {
  ChatModels,
  type ChatModelsError,
  type ChatModelsService,
  type ConnectedModel,
} from './ChatModels.ts'
import { TaskOrigins } from './TaskOrigins.ts'
import { renderTaskZoom } from './memoryTools.ts'

const WATCH_INTERVAL_MS = 15 * 60 * 1000

type TaskStatus =
  | Readonly<{ type: 'running' }>
  | Readonly<{ type: 'idle'; finished: number; delivered: boolean }>
  | Readonly<{ type: 'crashed'; message: string }>
  | Readonly<{ type: 'stopped'; reason: string }>

interface TaskReport {
  readonly name: string
  readonly runId: number
  readonly meta: Meta
  readonly text: string
  readonly markDelivered: (delivered: boolean) => Effect.Effect<void>
}

interface LiveTask {
  readonly name: string
  readonly sessionId: string
  readonly provider: string
  readonly model: string
  readonly reasoning: string
  readonly started: number
  readonly activity: number
  readonly stepStarted: number
  readonly step: TaskStep
  readonly status: TaskStatus
  readonly forMessage: string | undefined
  readonly runId: number
  readonly fiber: Fiber.Fiber<void, never> | undefined
  readonly watchdog: Fiber.Fiber<void, never> | undefined
  readonly origin: TurnOrigin
}

class TaskSupervisorError extends Schema.TaggedError<
  TaskSupervisorError,
  { readonly brand: unique symbol }
>()('TaskSupervisorError', { message: Schema.String }) {}

interface SpawnInput {
  readonly tasks: ReadonlyArray<{
    readonly task: string
    readonly provider?: string
    readonly model?: string
    readonly reasoning?: string
    readonly for?: string
  }>
}

export interface TaskSupervisorService {
  readonly spawn: (
    input: SpawnInput,
    origin: TurnOrigin,
    memoryPrefix: string,
  ) => Effect.Effect<string, TaskSupervisorError | ChatModelsError>
  readonly tell: (
    name: string,
    text: string,
    origin: TurnOrigin,
    forMessage?: string,
  ) => Effect.Effect<string, TaskSupervisorError | ChatModelsError>
  readonly stop: (names: ReadonlyArray<string>, reason?: string) => Effect.Effect<string>
  readonly list: Effect.Effect<string>
  readonly zoom: (name: string, offset: number) => Effect.Effect<string, TaskSupervisorError>
  readonly reportQueue: Queue.Queue<TaskReport>
  readonly running: Effect.Effect<boolean>
  readonly shutdown: Effect.Effect<void>
}

export class TaskSupervisor extends Context.Service<TaskSupervisor, TaskSupervisorService>()(
  '@blob-1/core/loops/TaskSupervisor',
) {
  static readonly layer = (watchIntervalMs = WATCH_INTERVAL_MS) =>
    Layer.effect(TaskSupervisor, makeTaskSupervisor(watchIntervalMs))
}

const supervisorError = (message: string) => new TaskSupervisorError({ message })

const formatDurationMs = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`
}

const stepText = (step: TaskStep) => (step.type === 'tool' ? `tool ${step.name}` : step.type)

const randomName = Effect.fnUntraced(function* () {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
  let name = ''
  for (let index = 0; index < 10; index += 1) {
    const value = yield* Random.nextIntBetween(0, alphabet.length, { halfOpen: true })
    name += alphabet.charAt(value)
  }
  return name
})

const normalizeFor = (value: string | undefined) => {
  if (value === undefined) return undefined
  if (!/^m\d+$/.test(value)) throw supervisorError('invalid message id')
  return `m${BigInt(value.slice(1)).toString()}`
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

const reasoningLevel = (value: string | undefined) =>
  value === 'off' ||
  value === 'low' ||
  value === 'medium' ||
  value === 'high' ||
  value === 'xhigh' ||
  value === 'max'
    ? value
    : undefined

const resolveSpawnChoices = Effect.fn('TaskSupervisor.resolveSpawnChoices')(function* (
  models: ChatModelsService,
  input: SpawnInput,
) {
  const connected: Array<ConnectedModel | undefined> = []
  for (const task of input.tasks) {
    if (task.reasoning !== undefined && reasoningLevel(task.reasoning) === undefined) {
      return yield* supervisorError(`invalid reasoning: ${task.reasoning}`)
    }
    const explicit = task.provider !== undefined || task.model !== undefined
    if (explicit && (task.provider === undefined || task.model === undefined)) {
      return yield* supervisorError('explicit selection requires both provider and model')
    }
    if (!explicit) {
      connected.push(
        task.reasoning === undefined
          ? undefined
          : yield* models.connect(undefined, reasoningLevel(task.reasoning)),
      )
      continue
    }
    connected.push(
      yield* models.connect(
        { provider: task.provider!, model: task.model! },
        reasoningLevel(task.reasoning),
      ),
    )
  }
  return connected
})

const makeTaskSupervisor = Effect.fn('TaskSupervisor.make')(function* (watchIntervalMs: number) {
  const clock = yield* Clock.Clock
  const context = yield* Effect.context<never>()
  const runSync = Effect.runSyncWith(context)
  const now = () => Number(clock.monotonicTimeNanosUnsafe() / 1_000_000n)
  const taskSessions = yield* TaskSessions
  const models = yield* ChatModels
  const origins = yield* TaskOrigins
  const skillsOption = yield* Effect.serviceOption(Skills)
  const mcpOption = yield* Effect.serviceOption(McpTools)
  const states = yield* Ref.make<ReadonlyMap<string, LiveTask>>(new Map())
  const reports = yield* Queue.unbounded<TaskReport>()

  const getState = (name: string) => Ref.get(states).pipe(Effect.map(current => current.get(name)))

  const updateState = (name: string, update: (task: LiveTask) => LiveTask) =>
    Ref.update(states, current => {
      const task = current.get(name)
      if (task === undefined) return current
      const next = new Map(current)
      next.set(name, update(task))
      return next
    })

  const removeState = (name: string) =>
    Ref.update(states, current => {
      const next = new Map(current)
      next.delete(name)
      return next
    })

  const markDelivered = (name: string, runId: number, delivered: boolean) =>
    updateState(name, task =>
      task.runId === runId && task.status.type === 'idle'
        ? { ...task, status: { ...task.status, delivered } }
        : task,
    )

  const pushReport = (
    name: string,
    runId: number,
    status: ReportStatus,
    text: string,
    forMessage?: string,
  ) =>
    Queue.offer(reports, {
      name,
      runId,
      meta: {
        type: 'report',
        status,
        task: name,
        for_message: forMessage ?? null,
      },
      text,
      markDelivered: delivered => markDelivered(name, runId, delivered),
    }).pipe(Effect.asVoid)

  const finishRun = Effect.fnUntraced(function* (
    name: string,
    runId: number,
    status: 'done' | 'failed',
    text: string,
  ) {
    const task = yield* getState(name)
    if (task?.runId !== runId || task.status.type !== 'running') return
    yield* updateState(name, current => ({
      ...current,
      activity: now(),
      step: { type: 'idle' },
      status: { type: 'idle', finished: now(), delivered: false },
      fiber: undefined,
    }))
    yield* pushReport(name, runId, status, text, task.forMessage)
  })

  const crashRun = Effect.fnUntraced(function* (name: string, runId: number, message: string) {
    const task = yield* getState(name)
    if (task?.runId !== runId || task.status.type !== 'running') return
    const dropped = (yield* taskSessions.takeSteering(task.sessionId)).length
    yield* updateState(name, current => ({
      ...current,
      activity: now(),
      step: { type: 'idle' },
      status: { type: 'crashed', message },
      fiber: undefined,
    }))
    yield* pushReport(
      name,
      runId,
      'crashed',
      `error: task crashed: ${message}${dropped === 0 ? '' : `\ndropped steering input${dropped === 1 ? '' : 's'}: ${dropped}`}`,
      task.forMessage,
    )
  })

  const launchWatchdog = Effect.fn('TaskSupervisor.launchWatchdog')(function* (
    name: string,
    runId: number,
  ) {
    const program = Effect.forever(
      Effect.gen(function* () {
        yield* Effect.sleep(Duration.millis(watchIntervalMs))
        const task = yield* getState(name)
        if (task?.runId !== runId || task.status.type !== 'running') {
          return yield* Effect.interrupt
        }
        yield* Queue.offer(reports, {
          name,
          runId,
          meta: {
            type: 'reminder',
            task: name,
            running: formatDurationMs(now() - task.started),
            last_activity: formatDurationMs(now() - task.activity),
            for_message: null,
          },
          text: `${name} has been running for ${formatDurationMs(now() - task.started)} with no report. Its last activity was ${formatDurationMs(now() - task.activity)} ago: ${stepText(task.step)}. Call tasks, then zoom or tell or stop it.`,
          markDelivered: () => Effect.void,
        })
      }),
    )
    return yield* Effect.forkDetach(program)
  })

  const runOnce = Effect.fn('TaskSupervisor.runOnce')(function* (
    name: string,
    runId: number,
    connected: ConnectedModel,
    userMessage: string | undefined,
  ) {
    const task = yield* getState(name)
    if (task === undefined) return yield* supervisorError(`unknown task ${name}`)
    const current = yield* models.current
    const origin = (yield* origins.get(task.sessionId)) ?? task.origin
    const skills = Option.isSome(skillsOption)
      ? yield* skillsOption.value.usableEntries('task').pipe(Effect.orElseSucceed(() => []))
      : []
    const mcpServers = Option.isSome(mcpOption)
      ? yield* mcpOption.value.describe.pipe(Effect.orElseSucceed(() => []))
      : []
    return yield* taskSessions.run(task.sessionId, userMessage, {
      llm: connected.llm,
      origin,
      images: connected.selection.images,
      skills,
      mcpServers,
      compaction: {
        ...(connected.contextWindow === undefined
          ? {}
          : { contextWindow: connected.contextWindow }),
        ...(current.summarizer?.contextWindow === undefined
          ? {}
          : { summarizerWindow: current.summarizer.contextWindow }),
      },
      resolveSummarizer: () => {
        const summarizer = models.summarizerSnapshot()
        return summarizer === undefined
          ? undefined
          : {
              llm: summarizer.llm,
              ...(summarizer.contextWindow === undefined
                ? {}
                : { contextWindow: summarizer.contextWindow }),
            }
      },
      onStep: step => {
        runSync(
          updateState(name, currentTask =>
            currentTask.runId === runId && currentTask.status.type === 'running'
              ? {
                  ...currentTask,
                  activity: now(),
                  stepStarted:
                    stepText(currentTask.step) === stepText(step) ? currentTask.stepStarted : now(),
                  step,
                }
              : currentTask,
          ),
        )
      },
    })
  })

  const workLoop = Effect.fnUntraced(function* (
    name: string,
    runId: number,
    connected: ConnectedModel,
    initialMessage: string | undefined,
  ) {
    let message = initialMessage
    for (;;) {
      const exit = yield* Effect.exit(runOnce(name, runId, connected, message))
      const task = yield* getState(name)
      if (task?.runId !== runId) return
      if (Exit.isFailure(exit)) {
        const failure = Cause.findError(exit.cause)
        if (Result.isSuccess(failure)) {
          yield* finishRun(name, runId, 'failed', `error: ${errorMessage(failure.success)}`)
        } else if (Cause.hasInterruptsOnly(exit.cause)) {
          return
        } else {
          const defect = Cause.findDefect(exit.cause)
          yield* crashRun(
            name,
            runId,
            Result.isSuccess(defect)
              ? errorMessage(defect.success)
              : String(Cause.squash(exit.cause)),
          )
        }
        return
      }
      const steering = yield* taskSessions.takeSteering(task.sessionId)
      if (steering.length > 0) {
        message = steering[0]!.text
        for (const rest of steering.slice(1)) {
          yield* taskSessions.steer(task.sessionId, rest.text, rest.origin)
        }
        continue
      }
      yield* finishRun(name, runId, 'done', exit.value)
      return
    }
  })

  const launch = Effect.fnUntraced(function* (
    name: string,
    connected: ConnectedModel,
    userMessage: string | undefined,
    origin: TurnOrigin,
    forMessage: string | undefined,
  ) {
    const existing = yield* getState(name)
    if (existing === undefined) return yield* supervisorError(`unknown task ${name}`)
    yield* origins.set(existing.sessionId, origin)
    const runId = existing.runId + 1
    yield* updateState(name, task => ({
      ...task,
      started: now(),
      activity: now(),
      stepStarted: now(),
      step: { type: 'idle' },
      status: { type: 'running' },
      forMessage,
      runId,
      origin,
    }))
    const fiber = yield* Effect.forkDetach(workLoop(name, runId, connected, userMessage))
    const watchdog = yield* launchWatchdog(name, runId)
    yield* updateState(name, task => (task.runId === runId ? { ...task, fiber, watchdog } : task))
  })

  const spawn = Effect.fnUntraced(function* (
    input: SpawnInput,
    origin: TurnOrigin,
    memoryPrefix: string,
  ) {
    if (input.tasks.length === 0) return 'no tasks to spawn'
    for (const task of input.tasks) {
      if (task.for !== undefined && !/^m\d+$/.test(task.for)) {
        return yield* supervisorError('invalid message id')
      }
    }
    const explicit = yield* resolveSpawnChoices(models, input)
    const names: Array<string> = []
    const prepared: Array<{
      readonly name: string
      readonly connected: ConnectedModel
      readonly forMessage: string | undefined
    }> = []
    for (const [index, task] of input.tasks.entries()) {
      const connected = explicit[index] ?? (yield* models.connect())
      let name = ''
      let created = false
      for (let attempt = 0; attempt < 25 && !created; attempt += 1) {
        name = yield* randomName()
        created = yield* taskSessions.createTaskSession(
          name,
          `${memoryPrefix}\n\nYour task:\n\n${task.task}`,
          {
            provider: connected.selection.provider,
            model: connected.selection.model,
            reasoning: connected.selection.reasoning,
          },
        )
      }
      if (!created) return yield* supervisorError('could not allocate a task id')
      names.push(name)
      prepared.push({ name, connected, forMessage: normalizeFor(task.for) })
      yield* Ref.update(states, current =>
        new Map(current).set(name, {
          name,
          sessionId: `task:${name}`,
          provider: connected.selection.provider,
          model: connected.selection.model,
          reasoning: connected.selection.reasoning,
          started: now(),
          activity: now(),
          stepStarted: now(),
          step: { type: 'idle' },
          status: { type: 'running' },
          forMessage: normalizeFor(task.for),
          runId: 0,
          fiber: undefined,
          watchdog: undefined,
          origin,
        }),
      )
    }
    for (const task of prepared) {
      yield* launch(task.name, task.connected, undefined, origin, task.forMessage)
    }
    return names.join(', ')
  })

  const tell = Effect.fnUntraced(function* (
    name: string,
    text: string,
    origin: TurnOrigin,
    forMessage?: string,
  ) {
    const live = yield* getState(name)
    const nextOrigin =
      live?.origin === 'web' && origin !== 'web' ? origin : (live?.origin ?? origin)
    if (live !== undefined && live.status.type === 'running') {
      yield* origins.set(live.sessionId, nextOrigin)
      yield* updateState(name, task => ({ ...task, origin: nextOrigin }))
      yield* taskSessions.steer(live.sessionId, text, nextOrigin)
      return `steered ${name}`
    }
    const session = yield* taskSessions
      .load(`task:${name}`)
      .pipe(Effect.mapError(error => supervisorError(error.message)))
    if (session === undefined) return yield* supervisorError(`unknown task ${name}`)
    const choice = yield* taskSessions
      .taskChoice(name)
      .pipe(Effect.mapError(error => supervisorError(error.message)))
    let connected
    if (choice === undefined) {
      connected = yield* models.connect()
    } else {
      connected = yield* models
        .connect(
          { provider: choice.provider, model: choice.model },
          reasoningLevel(choice.reasoning) ?? 'medium',
        )
        .pipe(
          Effect.catch(error =>
            Effect.gen(function* () {
              yield* Effect.logWarning(error.message)
              return yield* models.connect()
            }),
          ),
        )
    }
    if (live === undefined) {
      yield* Ref.update(states, current =>
        new Map(current).set(name, {
          name,
          sessionId: `task:${name}`,
          provider: connected.selection.provider,
          model: connected.selection.model,
          reasoning: connected.selection.reasoning,
          started: now(),
          activity: now(),
          stepStarted: now(),
          step: { type: 'idle' },
          status: { type: 'running' },
          forMessage,
          runId: 0,
          fiber: undefined,
          watchdog: undefined,
          origin: nextOrigin,
        }),
      )
    } else {
      if (live.watchdog !== undefined) yield* Fiber.interrupt(live.watchdog)
      yield* updateState(name, task => ({
        ...task,
        provider: connected.selection.provider,
        model: connected.selection.model,
        reasoning: connected.selection.reasoning,
        origin: nextOrigin,
      }))
    }
    yield* launch(name, connected, text, nextOrigin, forMessage)
    return `resumed ${name}`
  })

  const stop = Effect.fnUntraced(function* (
    names: ReadonlyArray<string>,
    reason = 'stopped by user',
  ) {
    const results: Array<string> = []
    for (const name of names) {
      const task = yield* getState(name)
      if (task === undefined) {
        const stored = yield* taskSessions
          .load(`task:${name}`)
          .pipe(Effect.orElseSucceed(() => undefined))
        results.push(stored === undefined ? `unknown task ${name}` : `${name}: already finished`)
        continue
      }
      if (task.status.type === 'running') {
        yield* updateState(name, current => ({
          ...current,
          step: { type: 'idle' },
          status: { type: 'stopped', reason },
          fiber: undefined,
        }))
        if (task.watchdog !== undefined) yield* Fiber.interrupt(task.watchdog)
        if (task.fiber !== undefined) yield* Fiber.interrupt(task.fiber)
        yield* pushReport(name, task.runId, 'stopped', reason, task.forMessage)
        results.push(`stopped ${name}`)
        continue
      }
      yield* removeState(name)
      results.push(`removed ${name}`)
    }
    return results.join('\n')
  })

  const selectionSuffix = (task: {
    readonly provider: string
    readonly model: string
    readonly reasoning: string
  }) => `  provider=${task.provider} model=${task.model} reasoning=${task.reasoning}`

  const list = Effect.gen(function* () {
    const lines: Array<string> = []
    const live = [...(yield* Ref.get(states)).values()].sort((a, b) => a.name.localeCompare(b.name))
    for (const task of live) {
      if (task.status.type === 'running') {
        lines.push(
          `${task.name}  running  ${formatDurationMs(now() - task.started)}${selectionSuffix(task)}\n        now: ${stepText(task.step)} (${formatDurationMs(now() - task.stepStarted)})    last activity ${formatDurationMs(now() - task.activity)} ago`,
        )
      } else if (task.status.type === 'idle') {
        lines.push(
          `${task.name}  idle  finished ${formatDurationMs(now() - task.status.finished)} ago    report ${task.status.delivered ? 'delivered' : 'pending'}${selectionSuffix(task)}`,
        )
      } else if (task.status.type === 'crashed') {
        lines.push(
          `${task.name}  crashed  error: task crashed: ${task.status.message}${selectionSuffix(task)}`,
        )
      } else {
        lines.push(`${task.name}  stopped  ${task.status.reason}${selectionSuffix(task)}`)
      }
    }
    const liveNames = new Set(live.map(task => task.name))
    const stored = yield* taskSessions.list('task:').pipe(Effect.orElseSucceed(() => []))
    for (const id of stored) {
      const name = id.slice('task:'.length)
      if (liveNames.has(name)) continue
      const choice = yield* taskSessions
        .taskChoice(name)
        .pipe(Effect.orElseSucceed(() => undefined))
      lines.push(
        `${name}  idle  (from an earlier run)${choice === undefined ? '' : `  provider=${choice.provider} model=${choice.model} reasoning=${choice.reasoning}`}`,
      )
    }
    return lines.length === 0 ? 'No tasks.' : lines.join('\n')
  })

  const zoom = Effect.fnUntraced(function* (name: string, offset: number) {
    const session = yield* taskSessions
      .load(`task:${name}`)
      .pipe(Effect.mapError(error => supervisorError(error.message)))
    if (session === undefined) return yield* supervisorError(`unknown task ${name}`)
    return renderTaskZoom(session, offset)
  })

  const shutdown = Effect.gen(function* () {
    const tasks = [...(yield* Ref.get(states)).values()]
    for (const task of tasks) {
      if (task.watchdog !== undefined) yield* Fiber.interrupt(task.watchdog)
      if (task.fiber !== undefined) yield* Fiber.interrupt(task.fiber)
    }
  })

  return TaskSupervisor.of({
    spawn,
    tell,
    stop,
    list,
    zoom,
    reportQueue: reports,
    running: Ref.get(states).pipe(
      Effect.map(tasks => [...tasks.values()].some(task => task.status.type === 'running')),
    ),
    shutdown,
  })
})
