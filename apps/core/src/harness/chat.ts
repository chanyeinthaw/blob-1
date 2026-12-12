import { DateTime, Effect, Queue, Schedule, Schema, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import { Prompt } from 'effect/ai'
import { Changes, changed, now, problem } from '../shared/services.ts'
import { json } from '../shared/encoding.ts'
import { ok, rpc } from '../web/rpc.ts'
import type { Runtime } from '../runtime.ts'
import { str, params, num } from './arguments.ts'
import { webHistory, webMessage } from '../web/webchat.ts'
import { context } from './context.ts'
import { tasks, jobs } from './tasks.ts'
import { automation, scheduler } from '../automation/automation.ts'
import { toolResult } from './history.ts'
import { models, slots } from '../models/models.ts'
import { generate } from '../models/language.ts'
import { localDate, renderInput, type Meta } from '../memory/inputs.ts'
import { timezone, general } from '../storage/settings.ts'
import { readSkill } from '../skills/skills.ts'
import { shared } from './tools.ts'
import { clipTool } from '../memory/tree.ts'

interface Input {
  text: string
  kind: 'work' | 'user'
  meta: Meta
  eventId?: number
}
interface EventRow {
  id: number
  source: string
  name: string
  payload: string
  for_token: string | null
}
const due = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ due: Schema.Int, timezone: Schema.String })),
)
const eventMeta = Effect.fn('Chat.eventMeta')(function* (e: EventRow) {
  const home = (yield* general).webHome
  if (e.source.startsWith('task:'))
    return { type: 'report', task: e.name, status: e.source.slice(5), for: e.for_token } as const
  if (e.source === 'checkin') return { type: 'checkin', time: e.name, home } as const
  if (e.source === 'scheduled') {
    const info = yield* due(e.for_token)
    return {
      type: 'scheduled',
      id: e.name,
      due: DateTime.formatIso(DateTime.makeUnsafe(info.due * 1000)),
      timezone: info.timezone,
      home,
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
  return { type: 'event', source: e.source, name: e.name, for: e.for_token } as const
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
const controls = Effect.fn('Chat.controls')(function* (rt: Runtime) {
  const task = yield* tasks(rt)
  const job = yield* jobs
  const operations = {
    spawn: task.spawn,
    tell: task.tell,
    stop: task.stop,
    tasks: () => task.list,
    job: job.start,
    jobs: () => json([...job.running]),
    stop_job: (p: Schema.JsonObject) => job.stop(str(p, 'id')),
    send: (p: Schema.JsonObject) =>
      Array.isArray(p.files) && p.files.length
        ? Effect.fail(problem('Web chat supports text only'))
        : webMessage(str(p, 'text')).pipe(Effect.map(id => 'Sent m' + id)),
    models: () => models.pipe(Effect.flatMap(json)),
    skill: (p: Schema.JsonObject) => readChatSkill(str(p, 'name'), num(p, 'offset', 1)),
  }
  const isControl = (name: string): name is keyof typeof operations =>
    Object.hasOwn(operations, name)
  const execute = Effect.fn('Chat.execute')(function* (
    ctx: Effect.Success<ReturnType<typeof context>>,
    name: string,
    p: Schema.JsonObject,
  ) {
    if (isControl(name)) return yield* operations[name](p)
    if (
      [
        'schedule',
        'schedules',
        'unschedule',
        'watch',
        'watches',
        'unwatch',
        'checkin',
        'settings',
        'status',
      ].includes(name)
    )
      return yield* automation(rt, name, p)
    return yield* shared(rt, ctx, name, p, false)
  })
  return { execute, active: task.active }
})
export const chat = Effect.fn('Chat.open')(function* (rt: Runtime) {
  const sql = yield* SqlClient.SqlClient
  const inbox = yield* Queue.unbounded<Input>()
  const { execute, active } = yield* controls(rt)
  const { memory } = rt
  let busy = false
  let queuedId = 0
  const drain = Effect.gen(function* () {
    if (!(yield* slots).main) return
    const rows = yield* sql<EventRow>`select * from pending_events where id>${queuedId} order by id`
    for (const row of rows) {
      const meta = yield* eventMeta(row)
      yield* Queue.offer(inbox, { kind: 'work', text: row.payload, eventId: row.id, meta })
      queuedId = row.id
    }
  })
  const admit = Effect.fn('Chat.admit')(function* (input: Input) {
    const { first, date } = yield* memory.append(input.kind, input.text, input.meta)
    if (input.eventId) yield* sql`delete from pending_events where id=${input.eventId}`
    return renderInput(
      first,
      input.text,
      input.meta,
      input.kind === 'user' ? localDate(date, yield* timezone) : undefined,
    )
  })
  const turn = Effect.fn('Chat.turn')(function* (input: Input) {
    const view = yield* memory.settle
    const message = yield* admit(input)
    const ctx = yield* context(rt, 'chat')
    let prompt = Prompt.make([
      { role: 'system', content: ctx.system },
      { role: 'user', content: view },
      { role: 'user', content: message },
    ])
    while (true) {
      const { output } = yield* generate('chat', prompt, ctx.specs, undefined, 'chat')
      if (!output.toolCalls.length && output.text.trim() === 'NO_UPDATES') return
      if (output.text) yield* memory.append('assistant', output.text)
      if (!output.toolCalls.length) return
      prompt = Prompt.concat(prompt, Prompt.fromResponseParts(output.content))
      for (const call of output.toolCalls) {
        yield* memory.append('tool', call.name + ' ' + (yield* json(call.params)))
        const result = yield* params(call.params).pipe(
          Effect.flatMap(p => execute(ctx, call.name, p)),
          Effect.catch(e => Effect.succeed('error: ' + e.message)),
        )
        const content = call.name === 'zoom' || call.name === 'skill' ? result : clipTool(result)
        yield* memory.append('echo', content)
        prompt = Prompt.concat(
          prompt,
          Prompt.fromMessages([toolResult(call.id, call.name, content)]),
        )
      }
      for (const extra of yield* Queue.clear(inbox))
        prompt = Prompt.concat(
          prompt,
          Prompt.make([{ role: 'user', content: yield* admit(extra) }]),
        )
    }
  })
  const process = Effect.fn('Chat.process')(function* (input: Input) {
    busy = true
    yield* changed('chat')
    yield* turn(input).pipe(
      Effect.catch(e => webMessage('Error: ' + e.message).pipe(Effect.asVoid)),
      Effect.ensuring(
        Effect.gen(function* () {
          busy = false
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
  return [
    rpc('chat.history', p =>
      Effect.gen(function* () {
        return {
          ...(yield* webHistory(p.before, p.limit)),
          working: active.size > 0,
          typingUntil: busy ? (yield* now) + 12 : null,
        }
      }),
    ),
    rpc('chat.send', p =>
      Effect.gen(function* () {
        if (!(yield* slots).main) return yield* problem('Configure a main model first')
        const message = String(yield* webMessage(p.text, false))
        const [dest] = yield* sql<{
          id: number
        }>`insert into destinations(messenger,channel,thread,dm) values('web','web','',1) on conflict(messenger,channel,thread) do update set dm=1 returning id`
        const meta = {
          type: 'message',
          messenger: 'web',
          place: { channel: 'web', thread: null, dm: true },
          message,
          author: { id: 'owner', name: 'Owner', bot: false },
          to: dest?.id ?? 1,
          where: 'web chat',
          earlier: null,
          quote: null,
          attachments: [],
          missed: [],
          inline: false,
          unaddressed: false,
        } as const
        yield* Queue.offer(inbox, { text: p.text, kind: 'user', meta })
        return ok
      }),
    ),
  ] as const
})
