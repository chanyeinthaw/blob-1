import { Extensions } from '@blob-1/extensions'
import { Effect, Predicate, Result } from 'effect'
import { SessionStore } from '@blob-1/storage/sessions'
import type { Slot } from '@blob-1/contracts'
import { checkpoint, reserve, tokens, type Entry } from '@blob-1/memory/checkpoint'
import { json } from '@blob-1/shared/encoding'
import { now, problem } from '@blob-1/shared'
import { appendEntry, history, toPrompt } from './history.ts'
import { models } from '@blob-1/llm/models'
import { generate } from '@blob-1/llm'
import { params } from '@blob-1/shared/arguments'
import { context } from './context.ts'
import { overflow } from '@blob-1/memory/summarize'
import { taskTool } from './tools.ts'

const limits = Effect.fn('Session.limits')(function* (choice: Slot) {
  const all = yield* models
  const size = (slot: Slot | null) => {
    const row = all.providers
      .find(p => p.id === slot?.provider)
      ?.models.find(m => m.id === slot?.model)
    return Math.min(row?.limit ?? Infinity, row?.context ?? Infinity)
  }
  const window = size(choice)
  const summaryWindow = all.compaction ? Math.min(size(all.compaction), size(all.main)) : window
  return { window, summaryWindow, summaryChoice: all.compaction ?? choice }
})
const compact = Effect.fn('Session.compact')(function* (
  name: string,
  view: readonly Entry[],
  choice: Slot,
  forced: boolean,
  system: string,
) {
  const store = yield* SessionStore
  const { window, summaryWindow, summaryChoice } = yield* limits(choice)
  if (!forced) {
    const usage = yield* store.usage(name)
    if (tokens(view, system, usage) <= Math.max(0, window - reserve)) return
  }
  const summary = yield* checkpoint(view, window, summaryWindow, forced, summaryChoice)
  if (!summary) return
  yield* store.transaction(
    Effect.gen(function* () {
      yield* appendEntry(name, { role: 'summary', ...summary })
      yield* store.resetUsage(name)
    }),
  )
  return yield* history(name)
})
const next = Effect.fn('Session.next')(function* (
  name: string,
  choice: Slot,
  ctx: Effect.Success<ReturnType<typeof context>>,
) {
  const store = yield* SessionStore
  const images = yield* store.acceptsImages(choice)
  const original = yield* history(name)
  const view = (yield* compact(name, original, choice, false, ctx.system)) ?? original
  const complete = Effect.fn('Session.complete')(function* (messages: readonly Entry[]) {
    return yield* generate(
      'task',
      yield* toPrompt(ctx.system, messages, images),
      ctx.specs,
      choice,
      'task:' + name,
    )
  })
  const result = yield* Effect.result(complete(view))
  if (Result.isSuccess(result)) return result.success
  if (!overflow(result.failure.message)) return yield* result.failure
  const reduced = yield* compact(name, view, choice, true, ctx.system)
  if (!reduced)
    return yield* problem('Context overflow recovery failed. Select a larger-context model.')
  return yield* complete(reduced)
})
const record = Effect.fn('Session.record')(function* (
  name: string,
  { output, usage }: Effect.Success<ReturnType<typeof next>>,
) {
  const store = yield* SessionStore
  if (output.text) yield* appendEntry(name, { role: 'assistant', content: output.text })
  for (const call of output.toolCalls)
    yield* appendEntry(name, {
      role: 'tool_call',
      tool_call_id: call.id,
      tool_name: call.name,
      content: yield* json(call.params),
    })
  const used = usage.inputTokens + usage.outputTokens
  if (used) yield* store.saveUsage(name, used, (yield* history(name)).length)
})
export interface Task {
  name: string
  choice: Slot
  reply: string | null
  steering: string[]
  step: string
  started: number
  activity: number
}
export const runTask = Effect.fn('Session.run')(function* (task: Task) {
  const store = yield* SessionStore
  const ctx = yield* context('task', task.name)
  const extensions = yield* Extensions
  yield* Effect.addFinalizer(() => extensions.endTask(task.name))
  const { name, choice } = task
  while (true) {
    for (const content of task.steering.splice(0))
      yield* appendEntry(name, { role: 'user', content })
    task.step = 'model'
    task.activity = yield* now
    const result = yield* next(name, choice, ctx)
    const { output } = result
    const results: Omit<Entry, 'position'>[] = []
    for (const call of output.toolCalls) {
      task.step = call.name
      task.activity = yield* now
      const content = yield* params(call.params).pipe(
        Effect.flatMap(p => taskTool(ctx, call.name, p)),
        Effect.catch(e => Effect.succeed('error: ' + e.message)),
      )
      results.push({
        role: 'tool_result' as const,
        tool_name: call.name,
        tool_call_id: call.id,
        ...(Predicate.isString(content) ? { content } : content),
      })
    }
    yield* store.transaction(
      Effect.gen(function* () {
        yield* record(name, result)
        for (const entry of results) yield* appendEntry(name, entry)
      }),
    )
    if (!output.toolCalls.length && !task.steering.length) return output.text
  }
}, Effect.scoped)
