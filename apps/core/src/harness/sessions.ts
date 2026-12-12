import { Effect, Predicate, Result } from 'effect'
import { SqlClient } from 'effect/sql'
import type { Slot } from '@blob-1/contracts'
import { checkpoint, reserve, tokens, type Entry } from '../memory/checkpoint.ts'
import { json } from '../shared/encoding.ts'
import { now, problem } from '../shared/services.ts'
import { appendEntry, history, toPrompt } from './history.ts'
import { models } from '../models/models.ts'
import { generate } from '../models/language.ts'
import type { Runtime } from '../runtime.ts'
import { params } from './arguments.ts'
import { context } from './context.ts'
import { overflow } from '../memory/summarize.ts'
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
  const sql = yield* SqlClient.SqlClient
  const { window, summaryWindow, summaryChoice } = yield* limits(choice)
  if (!forced) {
    const [usage] = yield* sql<{
      tokens: number
      boundary: number
    }>`select usage_tokens tokens,usage_boundary boundary from sessions where id=${'task:' + name} and usage_tokens is not null`
    if (tokens(view, system, usage) <= Math.max(0, window - reserve)) return
  }
  const summary = yield* checkpoint(view, window, summaryWindow, forced, summaryChoice)
  if (!summary) return
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* appendEntry(name, { role: 'summary', ...summary })
      yield* sql`update sessions set usage_tokens=null,usage_boundary=null where id=${'task:' + name}`
    }),
  )
  return yield* history(name)
})
const next = Effect.fn('Session.next')(function* (
  name: string,
  choice: Slot,
  ctx: Effect.Success<ReturnType<typeof context>>,
) {
  const sql = yield* SqlClient.SqlClient
  const images =
    !!(yield* sql`select 1 from model_images where provider=${choice.provider} and model=${choice.model}`)
      .length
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
  const sql = yield* SqlClient.SqlClient
  if (output.text) yield* appendEntry(name, { role: 'assistant', content: output.text })
  for (const call of output.toolCalls)
    yield* appendEntry(name, {
      role: 'tool_call',
      tool_call_id: call.id,
      tool_name: call.name,
      content: yield* json(call.params),
    })
  const used = usage.inputTokens + usage.outputTokens
  if (used)
    yield* sql`update sessions set usage_tokens=${used},usage_boundary=${(yield* history(name)).length} where id=${'task:' + name}`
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
export const runTask = Effect.fn('Session.run')(function* (rt: Runtime, task: Task) {
  const sql = yield* SqlClient.SqlClient
  const ctx = yield* context(rt, 'task')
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
        Effect.flatMap(p => taskTool(rt, ctx, call.name, p)),
        Effect.catch(e => Effect.succeed('error: ' + e.message)),
      )
      results.push({
        role: 'tool_result' as const,
        tool_name: call.name,
        tool_call_id: call.id,
        ...(Predicate.isString(content) ? { content } : content),
      })
    }
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* record(name, result)
        for (const entry of results) yield* appendEntry(name, entry)
      }),
    )
    if (!output.toolCalls.length && !task.steering.length) return output.text
  }
})
