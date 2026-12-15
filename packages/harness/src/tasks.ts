import { Memory } from '@blob-1/memory'
import { Effect, FiberMap, Schema, Schedule, Stream } from 'effect'
import { SessionStore } from '@blob-1/storage/sessions'
import { Reasoning, type Slot } from '@blob-1/contracts'
import { changed, now, problem } from '@blob-1/shared'
import { json } from '@blob-1/shared/encoding'
import { token } from '@blob-1/shared/crypto'
import { Environment } from '@blob-1/environment'
import { models } from '@blob-1/llm/models'
import { event } from '@blob-1/storage/events'
import { str } from '@blob-1/shared/arguments'
import { runTask, type Task } from './sessions.ts'

const decodeSpecs = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      task: Schema.NonEmptyString,
      provider: Schema.optional(Schema.String),
      model: Schema.optional(Schema.String),
      reasoning: Schema.optional(Reasoning),
      for: Schema.optional(Schema.String),
    }),
  ).check(Schema.isMinLength(1)),
)
const taskChoice = (
  spec: Partial<{
    provider: string | undefined
    model: string | undefined
    reasoning: Reasoning | undefined
  }>,
  main: Slot,
) => ({
  provider: spec.provider ?? main.provider,
  model: spec.model ?? main.model,
  reasoning: spec.reasoning ?? main.reasoning,
})
export const tasks = Effect.fn('Tasks.open')(function* () {
  const store = yield* SessionStore
  const active = new Map<string, Task>()
  const fibers = yield* FiberMap.make<string>()
  const launch = Effect.fn('Tasks.launch')(function* (task: Task) {
    const { name, reply } = task
    active.set(name, task)
    const report = (status: string, body: string) => event('task:' + status, name, body, reply)
    const run = runTask(task).pipe(
      Effect.matchEffect({
        onSuccess: body => report('done', body),
        onFailure: e => report('failed', e.message),
      }),
      Effect.ensuring(
        Effect.gen(function* () {
          active.delete(name)
          yield* changed('chat')
        }),
      ),
    )
    yield* FiberMap.run(fibers, name, run)
    yield* changed('chat')
  })
  const spawn = Effect.fn('Tasks.spawn')(function* (p: Schema.JsonObject) {
    const specs = yield* decodeSpecs(p.tasks)
    const all = yield* models
    if (!all.main) return yield* problem('No main model')
    const prepared: Task[] = []
    for (const spec of specs) {
      if (!!spec.provider !== !!spec.model) return yield* problem('Specify both provider and model')
      const choice = taskChoice(spec, all.main)
      if (
        !all.providers
          .find(provider => provider.id === choice.provider)
          ?.models.some(m => m.id === choice.model)
      )
        return yield* problem('Unknown task model')
      const ts = yield* now
      prepared.push({
        name: (yield* token).slice(0, 10),
        choice,
        reply: spec.for ?? null,
        steering: [],
        step: 'starting',
        started: ts,
        activity: ts,
      })
    }
    const view = yield* (yield* Memory).settle
    for (const [index, task] of prepared.entries()) {
      yield* store.create(task, view + '\n\nYour task:\n\n' + specs[index]?.task)
      yield* launch(task)
    }
    return prepared.map(t => t.name).join('\n')
  })
  const tell = Effect.fn('Tasks.tell')(function* (p: Schema.JsonObject) {
    const name = str(p, 'task'),
      message = str(p, 'text')
    const task = active.get(name)
    if (task) task.steering.push(message)
    else {
      const choice = yield* store.choice(name)
      if (!choice) return yield* problem('Unknown task')
      const ts = yield* now
      yield* launch({
        name,
        choice,
        reply: null,
        steering: [message],
        step: 'starting',
        started: ts,
        activity: ts,
      })
    }
    return 'Sent to ' + name
  })
  const stop = Effect.fn('Tasks.stop')(function* (p: Schema.JsonObject) {
    const name = str(p, 'task')
    const task = active.get(name)
    if (!task) return yield* problem('Task is not running')
    yield* FiberMap.remove(fibers, name)
    yield* event('task:stopped', name, str(p, 'reason', 'Stopped'), task.reply)
    return 'Stopped ' + name
  })
  const list = Effect.gen(function* () {
    const rows = yield* store.choices
    return yield* json(
      rows.map(({ id, provider, model, reasoning }) => ({
        id,
        provider,
        model,
        reasoning,
        step: active.get(id)?.step ?? 'idle',
      })),
    )
  })
  yield* Effect.gen(function* () {
    const ts = yield* now
    for (const t of active.values())
      yield* event(
        'reminder',
        t.name,
        `Running ${ts - t.started}s, last activity ${ts - t.activity}s ago: ${t.step}`,
        t.reply,
      )
  }).pipe(Effect.schedule(Schedule.spaced('15 minutes')), Effect.forkScoped)
  return { active, spawn, tell, stop, list }
})
export const jobs = Effect.gen(function* () {
  const fibers = yield* FiberMap.make<string>()
  const running = new Map<string, string>()
  const start = Effect.fn('Jobs.start')(function* (p: Schema.JsonObject) {
    const id = (yield* token).slice(0, 10)
    const cmd = str(p, 'command')
    running.set(id, str(p, 'description', cmd))
    const run = Effect.gen(function* () {
      const proc = yield* (yield* Environment).command(cmd)
      let tail = ''
      yield* proc.all.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runForEach(line =>
          Effect.gen(function* () {
            tail = (tail + line + '\n').slice(-8192)
            if (p.stream === true) yield* event('job', id, line.slice(0, 4096))
          }),
        ),
      )
      yield* event('job', id, 'exit ' + (yield* proc.exitCode) + '\n' + tail)
    })
    yield* FiberMap.run(
      fibers,
      id,
      run.pipe(
        Effect.scoped,
        Effect.catch(e => event('job', id, e.message)),
        Effect.ensuring(Effect.sync(() => running.delete(id))),
      ),
    )
    return id
  })
  const stop = Effect.fn('Jobs.stop')(function* (id: string) {
    yield* FiberMap.remove(fibers, id)
    return 'Stopped ' + id
  })
  return { start, stop, running }
})
