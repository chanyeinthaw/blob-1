/* oxlint-disable eslint/complexity, anti-slop/no-unknown-parameters -- Direct Rust turn-loop port; parsing and error branches mirror the reference control flow. */
import { Context, Effect, Layer, Option, Queue, Ref, Schema, Scope, Semaphore } from 'effect'
import { SqlClient } from 'effect/sql'

import { Jobs } from '../jobs/index.ts'
import { jobToolSpecs } from '../jobs/index.ts'
import { Memory } from '../memory/index.ts'
import { formatLocalTime } from '../calendar/time.ts'
import { buildChatPrompt, type SkillEntry } from '../skills/index.ts'
import { chatSkillTools, Skills } from '../skills/index.ts'
import { McpTools } from '../mcp/index.ts'
import type { Message } from '../models/index.ts'
import { storeError } from '../store/errors.ts'
import {
  Toolkit,
  ToolError,
  type Tool,
  type ToolContext,
  type TurnOrigin,
} from '../toolkit/Tool.ts'
import { AgentInbox, type InboxEntry } from './AgentInbox.ts'
import { ChatModels } from './ChatModels.ts'
import { PendingEvents, type PendingEvent } from './PendingEvents.ts'
import { CHAT_PROMPT, DEFAULT_INSTRUCTIONS } from './prompt.ts'
import { TaskSupervisor } from './TaskSupervisor.ts'
import { memoryTools } from './memoryTools.ts'
import { clipToolOutput } from '../memory/index.ts'
import { redactJsonValue } from '../memory/index.ts'
import { renderInput } from '../memory/index.ts'

export interface ChatLoopConfig {
  readonly agentId: string
  readonly workspace: string
  readonly messengerPrompt?: string
}

class ChatLoopError extends Schema.TaggedError<ChatLoopError, { readonly brand: unique symbol }>()(
  'ChatLoopError',
  { message: Schema.String },
) {}

export interface ChatLoopService {
  readonly run: (entry: InboxEntry) => Effect.Effect<string, ChatLoopError>
  readonly resume: Effect.Effect<string, ChatLoopError>
  readonly shutdown: Effect.Effect<void>
  readonly busy: Effect.Effect<boolean>
}

export class ChatLoop extends Context.Service<ChatLoop, ChatLoopService>()(
  '@blob-1/core/loops/ChatLoop',
) {
  static readonly layer = (config: ChatLoopConfig) => Layer.effect(ChatLoop, makeChatLoop(config))
}

const ModelsArgs = Schema.Struct({ search: Schema.optionalKey(Schema.String) })
const SpawnArgs = Schema.Struct({
  tasks: Schema.Array(
    Schema.Struct({
      task: Schema.String,
      for: Schema.optionalKey(Schema.String),
      provider: Schema.optionalKey(Schema.String),
      model: Schema.optionalKey(Schema.String),
      reasoning: Schema.optionalKey(Schema.String),
    }),
  ),
})
const NamesArgs = Schema.Struct({
  task: Schema.optionalKey(Schema.Array(Schema.String)),
  tasks: Schema.optionalKey(Schema.Array(Schema.String)),
  reason: Schema.optionalKey(Schema.String),
})
const TellArgs = Schema.Struct({
  task: Schema.String,
  text: Schema.String,
  for: Schema.optionalKey(Schema.String),
})
const decodeArgs = <S extends Schema.Constraint>(name: string, schema: S, args: string) =>
  Schema.decodeEffect(Schema.fromJsonString(schema))(args).pipe(
    Effect.mapError(
      error => new ToolError({ message: `Invalid arguments for tool "${name}": ${error.message}` }),
    ),
  )
const output = (content: string) => ({ content })
const toolError = (error: unknown) =>
  new ToolError({ message: error instanceof Error ? error.message : String(error) })

const staticTool = (name: string, description: string, inputSchema: string, run: Tool['run']) =>
  ({ spec: { name, description, inputSchema }, scopes: ['chat'], run }) satisfies Tool

const stringify = globalThis.JSON.stringify
const parseJson = globalThis.JSON.parse
const redactJsonStr = (text: string) => {
  try {
    const parsed: Schema.MutableJson = parseJson(text)
    return stringify(redactJsonValue(parsed))
  } catch {
    return text
  }
}

const makeChatLoop = Effect.fn('ChatLoop.make')(function* (config: ChatLoopConfig) {
  const memory = yield* Memory
  const models = yield* ChatModels
  const inbox = yield* AgentInbox
  const events = yield* PendingEvents
  const supervisor = yield* TaskSupervisor
  const sql = yield* SqlClient.SqlClient
  const toolkitOption = yield* Effect.serviceOption(Toolkit)
  const jobsOption = yield* Effect.serviceOption(Jobs)
  const mcpOption = yield* Effect.serviceOption(McpTools)
  const skillsOption = yield* Effect.serviceOption(Skills)
  const running = yield* Ref.make(0)
  const turnLock = yield* Semaphore.make(1)
  const scope = yield* Scope.Scope

  const timezone = sql<{ readonly timezone: string }>`
      SELECT timezone
      FROM clock
      WHERE agent_id = ${config.agentId} AND id = 1
    `.pipe(
    Effect.map(rows => rows[0]?.timezone ?? 'UTC'),
    Effect.mapError(storeError('ChatLoop.timezone')),
    Effect.orElseSucceed(() => 'UTC'),
  )

  const instructions = sql<{ readonly text: string }>`
      SELECT text
      FROM instructions
      WHERE agent_id = ${config.agentId} AND id = 1
    `.pipe(
    Effect.map(rows => rows[0]?.text ?? DEFAULT_INSTRUCTIONS),
    Effect.mapError(storeError('ChatLoop.instructions')),
  )

  const appendUser = Effect.fn('ChatLoop.appendUser')(function* (entry: InboxEntry) {
    const ids = yield* memory.append('user', entry.text, entry.meta)
    const first = ids[0] ?? 0
    if (entry.meta === undefined) {
      const date = yield* memory.date(first).pipe(Effect.orElseSucceed(() => ''))
      const tz = yield* timezone
      return `[${formatLocalTime(date, tz) ?? date}] ${entry.text}`
    }
    return renderInput(entry.meta, first, entry.text, undefined)
  })

  const memoryPrefix = Effect.gen(function* () {
    const count = yield* memory.count
    yield* memory.settle(count)
    return yield* memory.view
  })

  const coreTools = Effect.fn('ChatLoop.coreTools')(function* (context: ToolContext) {
    const tools: Array<Tool> = [
      ...memoryTools({ memory, zoomTask: supervisor.zoom }),
      staticTool(
        'models',
        'List the enabled providers and models spawn accepts, with model id, context window and reasoning levels. search filters the list.',
        '{"type":"object","properties":{"search":{"type":"string"}}}',
        Effect.fnUntraced(function* (args) {
          const input = yield* decodeArgs('models', ModelsArgs, args)
          return output(yield* models.list(input.search).pipe(Effect.mapError(toolError)))
        }),
      ),
      staticTool(
        'spawn',
        "Start one background task per item. provider, model and reasoning are optional per task; models lists the choices, and provider and model go together. Put the originating message's reply token in for. Never wait or poll for a task.",
        '{"type":"object","properties":{"tasks":{"type":"array","items":{"type":"object","properties":{"task":{"type":"string"},"for":{"type":"string","description":"Originating message reply token"},"provider":{"type":"string"},"model":{"type":"string"},"reasoning":{"type":"string","enum":["off","low","medium","high","xhigh","max"]}},"required":["task"]}}},"required":["tasks"]}',
        Effect.fnUntraced(function* (args) {
          const input = yield* decodeArgs('spawn', SpawnArgs, args)
          const prefix = yield* memoryPrefix.pipe(Effect.mapError(toolError))
          return output(
            yield* supervisor.spawn(input, context.origin, prefix).pipe(Effect.mapError(toolError)),
          )
        }),
      ),
      staticTool(
        'tasks',
        'List tasks, their status and what each is doing now.',
        '{"type":"object","properties":{}}',
        () => supervisor.list.pipe(Effect.map(output), Effect.mapError(toolError)),
      ),
      staticTool(
        'stop',
        'Stop one or more running tasks. Remove finished tasks from the live list. Give task ids from tasks.',
        '{"type":"object","properties":{"task":{"type":"array","items":{"type":"string"}},"reason":{"type":"string"}},"required":["task"]}',
        Effect.fnUntraced(function* (args) {
          const input = yield* decodeArgs('stop', NamesArgs, args)
          return output(yield* supervisor.stop(input.task ?? input.tasks ?? [], input.reason))
        }),
      ),
      staticTool(
        'tell',
        'Send a message to a task. It steers a running task, or resumes a finished one with the message as follow-up.',
        '{"type":"object","properties":{"task":{"type":"string"},"text":{"type":"string"},"for":{"type":"string"}},"required":["task","text"]}',
        Effect.fnUntraced(function* (args) {
          const input = yield* decodeArgs('tell', TellArgs, args)
          return output(
            yield* supervisor
              .tell(input.task, input.text, context.origin, input.for)
              .pipe(Effect.mapError(toolError)),
          )
        }),
      ),
    ]
    if (Option.isSome(jobsOption)) {
      const jobs = jobsOption.value
      for (const spec of jobToolSpecs) {
        tools.push(
          staticTool(spec.name, spec.description, spec.inputSchema, args =>
            jobs.execute(spec.name, args).pipe(Effect.map(output), Effect.mapError(toolError)),
          ),
        )
      }
    }
    if (Option.isSome(skillsOption)) {
      const skillTools = yield* chatSkillTools(skillsOption.value).pipe(
        Effect.orElseSucceed(() => []),
      )
      tools.push(...skillTools)
    }
    if (Option.isSome(toolkitOption)) {
      const external = yield* toolkitOption.value.tools(context)
      const names = new Set(tools.map(tool => tool.spec.name))
      tools.push(
        ...external.filter(tool => !names.has(tool.spec.name) && tool.scopes.includes('chat')),
      )
    }
    return tools
  })

  const systemPrompt = Effect.fn('ChatLoop.systemPrompt')(function* (
    chatSkills: ReadonlyArray<SkillEntry>,
    taskSkills: ReadonlyArray<SkillEntry>,
  ) {
    const instruction = yield* instructions.pipe(Effect.orElseSucceed(() => DEFAULT_INSTRUCTIONS))
    const mcp = Option.isSome(mcpOption)
      ? yield* mcpOption.value.describe.pipe(Effect.orElseSucceed(() => []))
      : []
    const suffix = buildChatPrompt(
      config.workspace,
      chatSkills,
      taskSkills,
      mcp.map(server => [server.id, server.description] as const),
    )
    const messenger =
      config.messengerPrompt === undefined || config.messengerPrompt === ''
        ? ''
        : `${config.messengerPrompt}\n\n`
    return `${instruction}\n\nThese instructions are current and override anything conflicting in your memory.\n\n${CHAT_PROMPT}\n\n${messenger}${suffix}`
  })

  const toolsFor = (origin: TurnOrigin) =>
    coreTools({ agentId: config.agentId, scope: 'chat', origin, workspace: config.workspace })

  const turn = Effect.fnUntraced(function* (
    inputText: string,
    view: string,
    origin: TurnOrigin,
    activeEvents: Ref.Ref<ReadonlySet<number>>,
  ) {
    const current = yield* models.current
    const chatSkills = Option.isSome(skillsOption)
      ? yield* skillsOption.value.usableEntries('chat').pipe(Effect.orElseSucceed(() => []))
      : []
    const taskSkills = Option.isSome(skillsOption)
      ? yield* skillsOption.value.usableEntries('task').pipe(Effect.orElseSucceed(() => []))
      : []
    const system = yield* systemPrompt(chatSkills, taskSkills)
    const messages: Array<Message> = [
      { type: 'user', text: view },
      { type: 'user', text: inputText },
    ]
    let currentOrigin = origin
    let tools = yield* toolsFor(currentOrigin)
    const cacheKey = `chat:${config.workspace}:`
    for (;;) {
      for (;;) {
        const steered = yield* inbox.poll(config.agentId)
        if (Option.isNone(steered)) break
        if (steered.value.origin !== currentOrigin && currentOrigin === 'web') {
          currentOrigin = steered.value.origin
          tools = yield* toolsFor(currentOrigin)
        }
        const rendered = yield* appendUser(steered.value)
        messages.push({ type: 'user', text: rendered })
      }
      const pending = yield* events.all(config.agentId).pipe(Effect.orElseSucceed(() => []))
      const activeIds = yield* Ref.get(activeEvents)
      for (const event of pending.filter(
        item => item.source === 'job' && !activeIds.has(item.id),
      )) {
        const entry: InboxEntry = {
          origin: 'event',
          text: event.payload,
          meta: {
            type: 'event',
            source: event.source,
            name: event.name,
            for_message: event.forToken,
          },
        }
        messages.push({ type: 'user', text: yield* appendUser(entry) })
        yield* Ref.update(activeEvents, ids => new Set(ids).add(event.id))
      }
      for (;;) {
        const report = yield* Queue.poll(supervisor.reportQueue)
        if (Option.isNone(report)) break
        yield* memory.append('work', report.value.text, report.value.meta)
        yield* report.value.markDelivered(true)
        messages.push({
          type: 'user',
          text: renderInput(report.value.meta, 0, report.value.text, undefined),
        })
      }
      const response = yield* current.main.llm.complete({
        system,
        messages,
        tools: tools.map(tool => tool.spec),
        cacheKey,
        kind: 'chat',
      })
      if (
        config.messengerPrompt !== undefined &&
        response.toolCalls.length === 0 &&
        response.text.trim() === 'NO_UPDATES'
      ) {
        return ''
      }
      if (response.text !== '') {
        yield* memory.append('assistant', response.text)
        messages.push({ type: 'assistant', text: response.text })
      }
      if (response.toolCalls.length === 0) return response.text
      for (const call of response.toolCalls) {
        messages.push({
          type: 'tool-call',
          id: call.id,
          name: call.name,
          arguments: call.arguments,
        })
      }
      for (const call of response.toolCalls) {
        yield* memory.append('tool', `${call.name} ${redactJsonStr(call.arguments)}`)
        const tool = tools.find(candidate => candidate.spec.name === call.name)
        const result = yield* (
          tool === undefined
            ? Effect.fail(new ToolError({ message: `unknown tool ${call.name}` }))
            : tool.run(call.arguments, {
                agentId: config.agentId,
                scope: 'chat',
                origin: currentOrigin,
                workspace: config.workspace,
              })
        ).pipe(Effect.result)
        const content =
          result._tag === 'Failure' ? `error: ${result.failure.message}` : result.success.content
        const clipped =
          call.name === 'zoom' || call.name === 'skill' ? content : clipToolOutput(content)
        yield* memory.append('echo', clipped)
        messages.push({
          type: 'tool-result',
          id: call.id,
          name: call.name,
          content: clipped,
          images: result._tag === 'Success' ? (result.success.images ?? []) : [],
        })
      }
    }
  })

  const chatError = (error: unknown) =>
    new ChatLoopError({ message: error instanceof Error ? error.message : String(error) })

  const runEntry = Effect.fn('ChatLoop.runEntry')(function* (
    entry: InboxEntry,
    origin: TurnOrigin,
    eventIds: ReadonlyArray<number>,
  ) {
    return yield* turnLock.withPermit(
      Effect.gen(function* () {
        yield* Ref.update(running, n => n + 1)
        const active = yield* Ref.make<ReadonlySet<number>>(new Set(eventIds))
        const result = yield* Effect.exit(
          Effect.gen(function* () {
            const view = yield* memoryPrefix
            const rendered = yield* appendUser(entry)
            return yield* turn(rendered, view, origin, active)
          }),
        )
        const settled = yield* Ref.get(active)
        if (result._tag === 'Success') {
          for (const id of settled) yield* events.delete(config.agentId, id).pipe(Effect.ignore)
        }
        yield* Ref.update(running, n => Math.max(0, n - 1))
        return yield* result
      }).pipe(Effect.mapError(chatError)),
    )
  })

  const resume: Effect.Effect<string, ChatLoopError> = turnLock.withPermit(
    Effect.gen(function* () {
      yield* Ref.update(running, n => n + 1)
      const active = yield* Ref.make<ReadonlySet<number>>(new Set<number>())
      const result = yield* Effect.exit(
        Effect.gen(function* () {
          const view = yield* memoryPrefix
          return yield* turn('', view, 'task', active)
        }),
      )
      if (result._tag === 'Success') {
        for (const id of yield* Ref.get(active))
          yield* events.delete(config.agentId, id).pipe(Effect.ignore)
      }
      yield* Ref.update(running, n => Math.max(0, n - 1))
      return yield* result
    }).pipe(Effect.mapError(chatError)),
  )

  const nextEvent = Effect.gen(function* () {
    for (;;) {
      const version = yield* events.version(config.agentId)
      const event = yield* events.next(config.agentId).pipe(Effect.orElseSucceed(() => undefined))
      if (event !== undefined) return event
      yield* events.waitSince(config.agentId, version)
    }
  })

  const waitForInput = Effect.raceAll([
    inbox.take(config.agentId).pipe(Effect.map(entry => ({ type: 'input' as const, entry }))),
    nextEvent.pipe(Effect.map(event => ({ type: 'event' as const, event }))),
    Queue.take(supervisor.reportQueue).pipe(
      Effect.map(report => ({ type: 'report' as const, report })),
    ),
  ])

  const loop = Effect.forever(
    Effect.gen(function* () {
      const input = yield* waitForInput
      if (input.type === 'input') {
        yield* runEntry(input.entry, input.entry.origin, []).pipe(
          Effect.catch(error =>
            Effect.logError(error instanceof Error ? error.message : String(error)),
          ),
        )
      } else if (input.type === 'event') {
        const event: PendingEvent = input.event
        yield* runEntry(
          {
            origin: 'event',
            text: event.payload,
            meta: {
              type: 'event',
              source: event.source,
              name: event.name,
              for_message: event.forToken,
            },
          },
          'event',
          [event.id],
        ).pipe(Effect.catch(error => Effect.logError(String(error))))
      } else {
        yield* Queue.offer(supervisor.reportQueue, input.report)
        yield* resume.pipe(Effect.catch(error => Effect.logError(error.message)))
      }
    }),
  )

  yield* Effect.forkIn(loop, scope)
  yield* Effect.addFinalizer(() => supervisor.shutdown)

  return ChatLoop.of({
    run: Effect.fn('ChatLoop.run')((entry: InboxEntry) =>
      runEntry(entry, entry.origin, []).pipe(
        Effect.mapError(
          error =>
            new ChatLoopError({
              message: error instanceof Error ? error.message : String(error),
            }),
        ),
      ),
    ),
    resume,
    shutdown: supervisor.shutdown,
    busy: Ref.get(running).pipe(Effect.map(count => count > 0)),
  })
})
