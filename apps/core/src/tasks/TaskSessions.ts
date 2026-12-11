/* oxlint-disable eslint/complexity -- The task loop is intentionally ported branch-for-branch; splitting it would obscure parity with Rust. */
import { Context, Effect, Layer, Ref, Result } from 'effect'

import type { CompletionResponse, Image, LlmError, Message } from '../models/index.ts'
import type { StoreError } from '../store/errors.ts'
import { Toolkit } from '../toolkit/Tool.ts'
import type { ToolContext, TurnOrigin } from '../toolkit/Tool.ts'
import { compactMessages, contextTokens } from './compaction.ts'
import { TaskCompactionError } from './errors.ts'
import { buildTaskSystemPrompt } from './prompt.ts'
import { TaskSessionStore } from './store.ts'
import type {
  CompactionOptions,
  TaskChoice,
  TaskRunOptions,
  TaskSession,
  TaskSessionUsage,
  TaskSteering,
  TaskStep,
} from './types.ts'
export interface TaskSessionsConfig {
  readonly agentId: string
  readonly workspace: string
}
type TaskRunError = StoreError | LlmError | TaskCompactionError
export interface TaskSessionsService {
  readonly run: (
    sessionId: string,
    userMessage: string | undefined,
    input: TaskRunOptions,
  ) => Effect.Effect<string, TaskRunError>
  readonly steer: (sessionId: string, text: string, origin: TurnOrigin) => Effect.Effect<void>
  readonly takeSteering: (sessionId: string) => Effect.Effect<ReadonlyArray<TaskSteering>>
  readonly createTaskSession: (
    name: string,
    text: string,
    choice: TaskChoice,
  ) => Effect.Effect<boolean, StoreError>
  readonly load: (id: string) => Effect.Effect<TaskSession | undefined, StoreError>
  readonly list: (prefix: string) => Effect.Effect<ReadonlyArray<string>, StoreError>
  readonly taskChoice: (name: string) => Effect.Effect<TaskChoice | undefined, StoreError>
}

interface MutableSession {
  readonly id: string
  readonly messages: Array<Message>
  usage: TaskSessionUsage | undefined
}

interface ResolvedCompactionOptions {
  readonly contextWindow: number | undefined
  readonly summarizerWindow: number | undefined
  readonly reserveTokens: number
  readonly keepRecentTokens: number
}

const saturatingHalf = (window: number, reserve: number) => Math.max(0, window - reserve) / 2

const observe = (input: TaskRunOptions, step: TaskStep) =>
  Effect.sync(() => {
    input.onStep?.(step)
  })

const defaultCompaction = (options: CompactionOptions | undefined) => ({
  contextWindow: options?.contextWindow,
  summarizerWindow: options?.summarizerWindow,
  reserveTokens: options?.reserveTokens ?? 16384,
  keepRecentTokens: options?.keepRecentTokens ?? 20000,
})

const usageTokens = (usage: NonNullable<CompletionResponse['usage']>) =>
  usage.total > 0 ? usage.total : usage.input + usage.output + usage.cacheRead + usage.cacheWrite

const viewIndices = (messages: ReadonlyArray<Message>) => {
  let summaryIndex: number | undefined
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]!.type === 'summary') {
      summaryIndex = i
      break
    }
  }
  if (summaryIndex === undefined) return messages.map((_, index) => index)
  const summary = messages[summaryIndex]!
  if (summary.type !== 'summary') return []
  const indices = [summaryIndex]
  for (let i = summary.firstKept; i < summaryIndex; i += 1) {
    if (messages[i]!.type !== 'summary') indices.push(i)
  }
  for (let i = summaryIndex + 1; i < messages.length; i += 1) indices.push(i)
  return indices
}

const viewMessages = (messages: ReadonlyArray<Message>) =>
  viewIndices(messages).map(index => messages[index]!)

const omitImages = (messages: ReadonlyArray<Message>, images: boolean) => {
  if (images) return messages
  return messages.map(message => {
    if (message.type !== 'tool-result' || message.images.length === 0) return message
    return {
      ...message,
      content: `${message.content}\n[image omitted: this model does not accept images; use a model with image input]`,
      images: [],
    }
  })
}

const fnv1a64 = (chunks: ReadonlyArray<Uint8Array>) => {
  let hash = 0xcbf29ce484222325n
  for (const chunk of chunks) {
    for (const byte of chunk) {
      hash ^= BigInt(byte)
      hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn
    }
  }
  return hash.toString(16).padStart(16, '0')
}

const encoder = new TextEncoder()
const taskPromptCacheKey = (workspace: string, sessionId: string) =>
  `blob-1:task:${fnv1a64([encoder.encode(workspace), encoder.encode('\0'), encoder.encode(sessionId)])}`

const overflowRecoveryError = () =>
  new TaskCompactionError({
    message:
      'Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model.',
  })

const unknownToolError = (name: string) =>
  `error: Invalid arguments for tool "${name}": unknown variant \`${name}\`, expected one of \`read\`, \`write\`, \`edit\`, \`bash\``

const makeTaskSessions = Effect.fn('makeTaskSessions')(function* (config: TaskSessionsConfig) {
  const toolkit = yield* Toolkit
  const store = yield* TaskSessionStore
  const steering = yield* Ref.make<ReadonlyMap<string, ReadonlyArray<TaskSteering>>>(new Map())

  const takeQueued = (sessionId: string) =>
    Ref.modify(steering, current => {
      const queued = current.get(sessionId) ?? []
      if (!current.has(sessionId)) return [queued, current] as const
      const next = new Map(current)
      next.delete(sessionId)
      return [queued, next] as const
    })

  const applySteering = Effect.fnUntraced(function* (sessionId: string, session: MutableSession) {
    const queued = yield* takeQueued(sessionId)
    for (const entry of queued) session.messages.push({ type: 'user', text: entry.text })
    return queued
  })

  const saveSession = (session: MutableSession) =>
    store.save(config.agentId, {
      id: session.id,
      messages: session.messages,
      usage: session.usage,
    })

  const compactSession = Effect.fnUntraced(function* (
    session: MutableSession,
    input: TaskRunOptions,
    compaction: ResolvedCompactionOptions,
    overflow: boolean,
  ) {
    let keep =
      compaction.contextWindow === undefined
        ? compaction.keepRecentTokens
        : Math.max(
            1,
            Math.min(
              compaction.keepRecentTokens,
              Math.floor(saturatingHalf(compaction.contextWindow, compaction.reserveTokens)),
            ),
          )
    if (overflow) {
      keep = Math.max(
        1,
        Math.min(
          keep,
          Math.floor(contextTokens('', viewMessages(session.messages), undefined) / 2),
        ),
      )
    }
    const resolved = input.resolveSummarizer?.()
    const llm = resolved?.llm ?? input.llm
    const window = resolved === undefined ? compaction.summarizerWindow : resolved.contextWindow
    const indices = viewIndices(session.messages)
    const view = viewMessages(session.messages)
    const compacted = yield* compactMessages(
      llm,
      view,
      keep,
      window,
      compaction.reserveTokens,
      () => {
        input.onStep?.({ type: 'model' })
      },
    )
    if (compacted === undefined) return false
    const firstKept = indices[compacted.cut]!
    const summary = { ...compacted.summary, firstKept }
    const projected = [summary, ...view.slice(compacted.cut)]
    if (overflow && contextTokens('', projected, undefined) >= contextTokens('', view, undefined)) {
      return false
    }
    session.messages.push(summary)
    session.usage = undefined
    yield* saveSession(session)
    return true
  })

  const runInner = Effect.fnUntraced(function* (
    sessionId: string,
    userMessage: string | undefined,
    input: TaskRunOptions,
  ) {
    const loaded = yield* store.load(config.agentId, sessionId)
    const session: MutableSession = {
      id: sessionId,
      messages: [...(loaded?.messages ?? [])],
      usage: loaded?.usage,
    }
    const skills = input.skills ?? []
    const mcpServers = input.mcpServers ?? []
    const system = buildTaskSystemPrompt(config.workspace, skills, mcpServers)
    const compaction = defaultCompaction(input.compaction)
    const images = input.images ?? false
    const cacheKey = taskPromptCacheKey(config.workspace, sessionId)
    let origin = input.origin

    if (userMessage !== undefined) {
      session.messages.push({ type: 'user', text: userMessage })
      yield* saveSession(session)
    }

    let overflowRetried = false
    let retrying = false
    for (;;) {
      for (const entry of yield* applySteering(sessionId, session)) origin = entry.origin

      if (
        !retrying &&
        compaction.contextWindow !== undefined &&
        contextTokens(system, viewMessages(session.messages), session.usage) >
          Math.max(0, compaction.contextWindow - compaction.reserveTokens)
      ) {
        yield* compactSession(session, input, compaction, false)
      }
      retrying = false

      yield* observe(input, { type: 'model' })
      const toolContext: ToolContext = {
        agentId: config.agentId,
        scope: 'task',
        origin,
        sessionId,
        workspace: config.workspace,
      }
      const tools = yield* toolkit.tools(toolContext)
      const view = omitImages(viewMessages(session.messages), images)
      const completed = yield* input.llm
        .complete({
          system,
          messages: view,
          tools: tools.map(tool => tool.spec),
          cacheKey,
          kind: 'task',
        })
        .pipe(Effect.result)

      if (Result.isFailure(completed)) {
        if (completed.failure._tag !== 'ModelContextOverflowError') {
          return yield* completed.failure
        }
        if (!overflowRetried) {
          if (yield* compactSession(session, input, compaction, true)) {
            overflowRetried = true
            retrying = true
            continue
          }
        }
        return yield* overflowRecoveryError()
      }

      const response = completed.success
      if (response.text !== '') session.messages.push({ type: 'assistant', text: response.text })

      if (response.toolCalls.length === 0) {
        if (response.usage !== undefined) {
          session.usage = {
            tokens: usageTokens(response.usage),
            viewBoundary: viewMessages(session.messages).length,
          }
        }
        const steered = yield* applySteering(sessionId, session)
        if (steered.length > 0) {
          for (const entry of steered) origin = entry.origin
          yield* saveSession(session)
          continue
        }
        yield* saveSession(session)
        return response.text
      }

      for (const call of response.toolCalls) {
        session.messages.push({
          type: 'tool-call',
          id: call.id,
          name: call.name,
          arguments: call.arguments,
        })
      }
      if (response.usage !== undefined) {
        session.usage = {
          tokens: usageTokens(response.usage),
          viewBoundary: viewMessages(session.messages).length,
        }
      }

      for (const call of response.toolCalls) {
        yield* observe(input, { type: 'tool', name: call.name })
        const tool = tools.find(candidate => candidate.spec.name === call.name)
        let content: string
        let resultImages: ReadonlyArray<Image>
        if (tool === undefined) {
          content = unknownToolError(call.name)
          resultImages = []
        } else {
          const executed = yield* tool.run(call.arguments, toolContext).pipe(Effect.result)
          if (Result.isSuccess(executed)) {
            content = executed.success.content
            resultImages = executed.success.images ?? []
          } else {
            content = `error: ${executed.failure.message}`
            resultImages = []
          }
        }
        yield* observe(input, { type: 'idle' })
        if (!images && resultImages.length > 0) {
          resultImages = []
          content +=
            '\n[image omitted: this model does not accept images; use a model with image input]'
        }
        session.messages.push({
          type: 'tool-result',
          id: call.id,
          name: call.name,
          content,
          images: resultImages,
        })
      }
      yield* saveSession(session)
    }
  })

  const run = Effect.fn('TaskSessions.run')(function* (
    sessionId: string,
    userMessage: string | undefined,
    input: TaskRunOptions,
  ) {
    return yield* runInner(sessionId, userMessage, input).pipe(
      Effect.ensuring(observe(input, { type: 'idle' })),
    )
  })

  const steer = Effect.fn('TaskSessions.steer')(function* (
    sessionId: string,
    text: string,
    origin: TurnOrigin,
  ) {
    yield* Ref.update(steering, current =>
      new Map(current).set(sessionId, [...(current.get(sessionId) ?? []), { text, origin }]),
    )
  })

  const takeSteering = Effect.fn('TaskSessions.takeSteering')(function* (sessionId: string) {
    return yield* takeQueued(sessionId)
  })

  const createTaskSession = Effect.fn('TaskSessions.createTaskSession')(function* (
    name: string,
    text: string,
    choice: TaskChoice,
  ) {
    return yield* store.createTaskSession(config.agentId, name, text, choice)
  })

  const load = Effect.fn('TaskSessions.load')(function* (id: string) {
    return yield* store.load(config.agentId, id)
  })

  const list = Effect.fn('TaskSessions.list')(function* (prefix: string) {
    return yield* store.sessionIds(config.agentId, prefix)
  })

  const taskChoice = Effect.fn('TaskSessions.taskChoice')(function* (name: string) {
    return yield* store.taskChoice(config.agentId, name)
  })

  return TaskSessions.of({
    run,
    steer,
    takeSteering,
    createTaskSession,
    load,
    list,
    taskChoice,
  })
})
export class TaskSessions extends Context.Service<TaskSessions, TaskSessionsService>()(
  '@blob-1/core/tasks/TaskSessions',
) {
  static readonly layer = (config: TaskSessionsConfig) =>
    Layer.effect(TaskSessions, makeTaskSessions(config)).pipe(Layer.provide(TaskSessionStore.layer))
}
