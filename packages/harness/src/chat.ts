import { MessengerRegistry, type Input } from '@blob-1/messenger'
import { Memory } from '@blob-1/memory'
import { maxChatImages } from '@blob-1/contracts'
import { loadImages, acceptsImages } from '@blob-1/messenger/images'
import { DateTime, Effect, Fiber, Predicate, Queue, Schedule, Schema, Stream } from 'effect'
import { pendingEvents, consumeEvent, type EventRow } from '@blob-1/storage/events'
import { MessengerStore } from '@blob-1/storage/messenger'
import { Prompt } from 'effect/ai'
import { Changes, changed, now, problem } from '@blob-1/shared'
import { json } from '@blob-1/shared/encoding'
import { str, num } from '@blob-1/shared/arguments'
import { webMessage } from '@blob-1/messenger/web'
import { pin, pinnedContext } from './pinned.ts'
import { context } from './context.ts'
import { tasks, jobs } from './tasks.ts'
import { automation, scheduler } from '@blob-1/automation'
import { toolReplies } from './history.ts'
import { models, slots } from '@blob-1/llm/models'
import { generate, type Generation } from '@blob-1/llm'
import { localDate, renderInput } from '@blob-1/memory/inputs'
import { timezone } from '@blob-1/storage'
import { readSkill } from '@blob-1/skills'
import { shared, validateToolParams } from './tools.ts'
import { clipTool } from '@blob-1/memory/tree'

const due = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ due: Schema.Int, timezone: Schema.String })),
)
const eventMeta = Effect.fn('Chat.eventMeta')(function* (e: EventRow) {
  if (e.source.startsWith('task:'))
    return { type: 'report', task: e.name, status: e.source.slice(5), for: e.for_token } as const
  if (e.source === 'checkin') return { type: 'checkin', time: e.name, home: true } as const
  if (e.source === 'scheduled') {
    const info = yield* due(e.for_token)
    return {
      type: 'scheduled',
      id: e.name,
      due: DateTime.formatIso(DateTime.makeUnsafe(info.due * 1000)),
      timezone: info.timezone,
      home: true,
    } as const
  }
  if (e.source === 'reminder')
    return {
      type: 'reminder',
      task: e.name,
      running: e.payload,
      last_activity: e.payload,
      for: e.for_token,
    } as const
  return {
    type: 'event',
    source: e.source,
    name: e.name,
    for: e.for_token,
    home: !e.for_token,
  } as const
})
const readChatSkill = Effect.fn('Chat.readSkill')(function* (name: string, offset: number) {
  const skill = yield* readSkill(name)
  if (skill.mode !== 'both' && skill.mode !== 'chat')
    return yield* problem('Skill disabled in chat')
  const lines = skill.content.split('\n')
  const start = Math.max(0, offset - 1)
  const page = lines.slice(start, start + 2000).join('\n')
  return (
    page + (start + 2000 < lines.length ? '\n[Continue with offset=' + (start + 2001) + ']' : '')
  )
})
const takePending = Effect.fn('Chat.takePending')(function* (inbox: Queue.Queue<Input>) {
  const pending: Input[] = []
  let remaining: number = maxChatImages
  while (yield* Queue.size(inbox)) {
    const { meta } = yield* Queue.peek(inbox)
    const count = meta.type === 'message' ? (meta.images?.length ?? 0) : 0
    if (count > remaining) break
    remaining -= count
    pending.push(yield* Queue.take(inbox))
  }
  return pending
})
const toolText = (name: string, body: string) =>
  name === 'zoom' || name === 'skill' ? body : clipTool(body)
const listModels = Effect.fn('Chat.models')(function* (search: string) {
  const all = yield* models
  const needle = search.trim().toLowerCase()
  if (!needle) return yield* json(all)
  const providers = all.providers
    .map(provider => ({
      ...provider,
      models: provider.models.filter(
        m => provider.id.toLowerCase().includes(needle) || m.id.toLowerCase().includes(needle),
      ),
    }))
    .filter(provider => provider.models.length > 0)
  return yield* json({ ...all, providers })
})
const controls = Effect.fn('Chat.controls')(function* () {
  const registry = yield* MessengerRegistry
  const task = yield* tasks()
  const job = yield* jobs
  const taskAction = Effect.fn('Chat.taskAction')(function* (p: Schema.JsonObject) {
    switch (p.action) {
      case 'spawn':
        return yield* task.spawn(p)
      case 'list':
        return yield* task.list
      case 'tell':
        return yield* task.tell(p)
      case 'stop':
        return yield* task.stop(p)
      case 'models':
        return yield* listModels(str(p, 'search'))
      default:
        return yield* problem('Unsupported task action')
    }
  })
  const jobAction = Effect.fn('Chat.jobAction')(function* (p: Schema.JsonObject) {
    switch (p.action) {
      case 'start':
        return yield* job.start(p)
      case 'list':
        return yield* json([...job.running])
      case 'stop':
        return yield* job.stop(str(p, 'id'))
      default:
        return yield* problem('Unsupported job action')
    }
  })
  const operations = {
    task: taskAction,
    job: jobAction,
    send: (p: Schema.JsonObject) => registry.send(p),
    notify: (p: Schema.JsonObject) => registry.notify(p),
    pin,
    skill: (p: Schema.JsonObject) => readChatSkill(str(p, 'name'), num(p, 'offset', 1)),
  }
  const isControl = (name: string): name is keyof typeof operations =>
    Object.hasOwn(operations, name)
  const execute = Effect.fn('Chat.execute')(function* (
    ctx: Effect.Success<ReturnType<typeof context>>,
    name: string,
    p: Schema.JsonObject,
    web: boolean,
    threadId: number | null,
  ) {
    if (isControl(name)) return yield* operations[name](p)
    if (name === 'schedule' || name === 'watch' || name === 'settings')
      return yield* automation(name, p)
    return yield* shared(ctx, name, p, false, web, threadId)
  })
  return { execute, active: task.active }
})
export const chat = Effect.fn('Chat.open')(function* () {
  const registry = yield* MessengerRegistry
  const { inbox } = registry
  const { execute, active } = yield* controls()
  const memory = yield* Memory
  const messengerDb = yield* MessengerStore
  let busy = false
  let activeThreadId: number | null = null
  let queuedId = 0
  const resolveWebThreadId = Effect.fn('Chat.webThreadId')(function* (input: Input) {
    if (input.meta.type !== 'message' || input.meta.messenger !== 'web') return null
    const [row] = yield* messengerDb.resolve(input.meta.to)
    return row?.thread && /^\d+$/.test(row.thread) ? Number(row.thread) : null
  })
  const drain = Effect.gen(function* () {
    if (!(yield* slots).main) return
    const rows = yield* pendingEvents(queuedId)
    for (const row of rows) {
      const meta = yield* eventMeta(row)
      yield* Queue.offer(inbox, { kind: 'work', text: row.payload, eventId: row.id, meta })
      queuedId = row.id
    }
  })
  const admit = Effect.fn('Chat.admit')(function* (input: Input) {
    const { first, date, meta } = yield* memory.append(input.kind, input.text, input.meta)
    if (input.eventId) yield* consumeEvent(input.eventId)
    const rendered = renderInput(
      first,
      input.text,
      meta ?? input.meta,
      input.kind === 'user' ? localDate(date, yield* timezone) : undefined,
    )
    const images = input.meta.type === 'message' ? input.meta.images : undefined
    if (!images?.length) return rendered
    return [
      Prompt.textPart({ text: rendered }),
      ...(yield* loadImages(images)).map(i => Prompt.filePart({ mediaType: i.mime, data: i.data })),
    ]
  })
  const runTool = Effect.fn('Chat.runTool')(function* (
    ctx: Effect.Success<ReturnType<typeof context>>,
    call: Generation['output']['toolCalls'][number],
    replies: ReturnType<typeof toolReplies>,
    web: boolean,
    threadId: number | null,
  ) {
    if (call.name !== 'pin')
      yield* memory.append('tool', call.name + ' ' + (yield* json(call.params)))
    const result = yield* validateToolParams(ctx, call).pipe(
      Effect.flatMap(p => execute(ctx, call.name, p, web, threadId)),
      Effect.catch(e => Effect.succeed('error: ' + e.message)),
    )
    const body = Predicate.isString(result) ? result : result.content
    const content = toolText(call.name, body)
    const reply = replies.result(
      call.id,
      call.name,
      content,
      Predicate.isString(result) ? undefined : result.images,
    )
    if (call.name !== 'pin') yield* memory.append('echo', content)
    return reply
  })
  const turn = Effect.fn('Chat.turn')(function* (input: Input, threadId: number | null) {
    const view = yield* memory.settle
    const message = yield* admit(input)
    const ctx = yield* context('chat')
    const web = input.meta.type === 'message' && input.meta.messenger === 'web'
    let prompt = Prompt.make([{ role: 'user', content: message }])
    while (true) {
      const current = yield* pinnedContext
      const prefix = Prompt.make([
        { role: 'system', content: ctx.system },
        { role: 'user', content: current ? view + '\n' + current : view },
      ])
      const { output } = yield* generate(
        'chat',
        Prompt.concat(prefix, prompt),
        ctx.tools,
        undefined,
        'chat',
      )
      if (!output.toolCalls.length && output.text.trim() === 'NO_UPDATES') return
      if (output.text) yield* memory.append('assistant', output.text)
      if (!output.toolCalls.length) return
      prompt = Prompt.concat(prompt, Prompt.fromResponseParts(output.content))
      const replies = toolReplies(yield* acceptsImages)
      for (const call of output.toolCalls) {
        const reply = yield* runTool(ctx, call, replies, web, threadId)
        prompt = Prompt.concat(prompt, Prompt.fromMessages([reply]))
      }
      prompt = Prompt.concat(prompt, Prompt.fromMessages(replies.flush()))
      for (const extra of yield* takePending(inbox))
        prompt = Prompt.concat(
          prompt,
          Prompt.make([{ role: 'user', content: yield* admit(extra) }]),
        )
    }
  })
  const process = Effect.fn('Chat.process')(function* (input: Input) {
    busy = true
    activeThreadId = yield* resolveWebThreadId(input)
    yield* changed('chat')
    const typingFiber =
      input.meta.type === 'message' && input.meta.messenger !== 'web'
        ? yield* registry
            .typing(input.meta.to)
            .pipe(
              Effect.repeat({ schedule: Schedule.spaced('8 seconds'), times: 75 }),
              Effect.forkDetach,
            )
        : undefined
    yield* turn(input, activeThreadId).pipe(
      Effect.catch(e =>
        webMessage('Error: ' + e.message, { threadId: activeThreadId }).pipe(Effect.asVoid),
      ),
      Effect.ensuring(
        Effect.gen(function* () {
          if (typingFiber) yield* Fiber.interrupt(typingFiber)
          yield* registry.endTurn
          busy = false
          activeThreadId = null
          yield* changed('chat')
        }),
      ),
    )
  })
  yield* Stream.fromQueue(inbox).pipe(
    Stream.runForEach(input => process(input).pipe(Effect.catch(Effect.logError))),
    Effect.forkScoped,
  )
  const changes = yield* Changes
  yield* Stream.fromPubSub(changes).pipe(
    Stream.filter(t => t === 'events' || t === 'models'),
    Stream.runForEach(() => drain.pipe(Effect.catch(Effect.logError))),
    Effect.forkScoped,
  )
  yield* drain
  yield* scheduler
  yield* Effect.gen(function* () {
    if (busy) yield* changed('chat')
  }).pipe(Effect.repeat(Schedule.spaced('6 seconds')), Effect.forkScoped)
  return {
    status: Effect.gen(function* () {
      return {
        working: active.size > 0,
        workingTasks: active.size,
        typingUntil: busy ? (yield* now) + 12 : null,
        typingThreadId: busy ? activeThreadId : null,
      }
    }),
  }
})
