import { Duration, Effect, Result, Schedule } from 'effect'
import { Prompt } from 'effect/ai'
import { generate } from '@blob-1/llm'
import { slots } from '@blob-1/llm/models'
import { COMPACTION_PROMPT } from './prompts.ts'
import { children, end, flat, ref, start, type Part } from './tree.ts'
import { clipBytes, escape } from '@blob-1/shared/encoding'

export const overflow = (message: string) =>
  /context.{0,20}(overflow|exceed|length|window|limit)|too many tokens|prompt is too long/i.test(
    message,
  )
const limit = 512
const memoryPrompt = (p: Part, source: string, view: string) => {
  const [a, b] = children(p)
  const ruler = '-'.repeat(limit)
  const task =
    p.l === 0
      ? `Compaction: compress message ${p.i} into one line of at most ${limit} bytes\n(about 70 words), the length of this ruler:\n${ruler}`
      : `Compaction: merge lines ${ref(a)} and ${ref(b)}, adjacent, into one line of at most\n${limit} bytes (about 70 words), the length of this ruler:\n${ruler}\n<chat> may hold their messages, ${start(p)} to ${end(p) - 1}, in more detail: take details\nof them from there too.`
  return `${view}\n\n${task}\n<input>\n${escape(source)}\n</input>`
}
const terminal = (message: string) =>
  overflow(message) || /refus|content policy|ContentPolicyError/i.test(message)
const patience = Schedule.exponential('2 seconds').pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.seconds(30))),
  ),
  Schedule.upTo({ duration: '2 minutes' }),
)
const firstAnswer = Effect.fn('summarizeNode.first')(function* (p: Part, request: Prompt.Prompt) {
  const compaction = generate('compaction', request)
  if (p.l > 0) return yield* compaction
  const { main } = yield* slots
  const patient = compaction.pipe(
    Effect.retry({ schedule: patience, while: e => !terminal(e.message) }),
  )
  if (!main) return yield* patient
  return yield* patient.pipe(
    Effect.catchIf(
      error => !terminal(error.message),
      error =>
        Effect.logWarning('Compaction model unavailable, summarizing with the main model', {
          node: ref(p),
          error: error.message,
        }).pipe(Effect.andThen(generate('compaction', request, [], main))),
    ),
  )
})
const giveUp = Effect.fn('summarizeNode.giveUp')(function* (
  p: Part,
  error: Effect.Error<ReturnType<typeof firstAnswer>>,
  answered: boolean,
) {
  if (answered || terminal(error.message)) return
  if (p.l > 0) return yield* error
  yield* Effect.logWarning('Summary unavailable, clipping the message', {
    node: ref(p),
    error: error.message,
  })
})
export const summarizeNode = Effect.fn('summarizeNode')(function* (
  p: Part,
  source: string,
  view: string,
) {
  const base = memoryPrompt(p, source, view)
  let prompt = base
  let shortest: string | undefined
  for (let attempt = 0; attempt < 5; attempt++) {
    const request = Prompt.make([
      { role: 'system', content: COMPACTION_PROMPT },
      { role: 'user', content: prompt },
    ])
    const result = yield* Effect.result(
      attempt === 0 ? firstAnswer(p, request) : generate('compaction', request),
    )
    if (Result.isFailure(result)) {
      yield* giveUp(p, result.failure, shortest !== undefined)
      break
    }
    const answer = result.success.output.text.trim()
    if (!answer) break
    const length = Buffer.byteLength(answer)
    if (!shortest || length < Buffer.byteLength(shortest)) shortest = answer
    if (length <= limit) break
    prompt = `${base}\n\nToo long: your last line for this <input> was ${length} bytes,\nover the ${limit}-byte limit. Write the whole line again, cutting just\nenough of the least valuable items to fit before this cut:\n${escape(clipBytes(answer, limit))}| ← LIMIT`
  }
  return shortest ?? clipBytes(flat(source), limit)
})
