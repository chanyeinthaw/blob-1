import { Effect, Predicate, Redacted, Schema } from 'effect'
import { HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'
import { Prompt } from 'effect/ai'
import { ModelStore } from '@blob-1/storage/llm'
import { credentials, slots, providers } from './models.ts'
import { generate } from './language.ts'
import { json } from '@blob-1/shared/encoding'
import { changed, now, problem } from '@blob-1/shared'

const Question = Schema.Struct({
  state: Schema.String,
  instructions: Schema.String,
  criteria: Schema.Array(
    Schema.Union([
      Schema.String,
      Schema.Struct({ label: Schema.String, description: Schema.String }),
    ]),
  ).check(Schema.isMinLength(2)),
})
type DecodedQuestion = typeof Question.Type
const decodeQuestion = Schema.decodeUnknownEffect(Question)
const criterion = (c: string | { label: string; description: string }) =>
  Predicate.isString(c) ? [c, c] : [c.label, c.description]
const answer = Schema.Struct({
  answers: Schema.Struct({
    decision: Schema.Struct({
      choice: Schema.String,
      probabilities: Schema.Record(
        Schema.String,
        Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
      ),
    }),
  }),
  usage: Schema.optional(
    Schema.Struct({
      input_tokens: Schema.optional(Schema.Finite),
      output_tokens: Schema.optional(Schema.Finite),
    }),
  ),
})
const decodeAnswer = HttpClientResponse.schemaBodyJson(
  Schema.Union([
    answer,
    Schema.Struct({
      success: Schema.optional(Schema.Boolean),
      result: answer,
    }),
  ]),
)
const decisionTarget = (url: string, model: string) =>
  url.includes('api.cloudflare.com/')
    ? { model: model.split('/').at(-1), url: url + '/' + model }
    : { model, url }

const decideWithUtility = Effect.fn('decideWithUtility')(function* (
  q: DecodedQuestion,
  criteria: Record<string, string>,
  labels: readonly string[],
) {
  const instructions = q.instructions + '\nReturn only one label from ' + (yield* json(criteria))
  const { output } = yield* generate(
    'utility',
    Prompt.make([
      { role: 'system', content: instructions },
      { role: 'user', content: q.state },
    ]),
  )
  const raw = output.text
    .trim()
    .replace(/[.!]+$/, '')
    .toLowerCase()
  const choice = labels.find(k => k.toLowerCase() === raw)
  if (!choice) return yield* problem('Invalid decision label')
  return { choice, probability: null, source: 'utility' as const }
})

type DecisionAnswer = typeof answer.Type

const extractChoice = (
  result: DecisionAnswer['answers']['decision'],
  labels: readonly string[],
) => {
  const choice = labels.find(k => k.toLowerCase() === result.choice.toLowerCase())
  if (!choice) return null
  const probability = result.probabilities[result.choice] ?? result.probabilities[choice]
  return probability === undefined ? null : { choice, probability }
}

const recordDecisionUsage = Effect.fn('recordDecisionUsage')(function* (
  decision: { readonly provider: string; readonly model: string },
  usage: DecisionAnswer['usage'],
) {
  if (!usage) return
  yield* (yield* ModelStore).recordUsage({
    now: yield* now,
    kind: 'utility',
    provider: decision.provider,
    model: decision.model,
    input: usage.input_tokens ?? 0,
    cached: 0,
    output: usage.output_tokens ?? 0,
  })
  yield* changed('usage')
})

const decideWithModel = Effect.fn('decideWithModel')(function* (
  decision: { readonly provider: string; readonly model: string },
  q: DecodedQuestion,
  criteria: Record<string, string>,
  labels: readonly string[],
) {
  const provider = (yield* providers).find(p => p.id === decision.provider)
  if (!provider) return yield* problem('Missing decision provider')
  const { apiUrl, apiKey } = yield* credentials(provider)
  const { model, url } = decisionTarget(apiUrl, decision.model)
  const request = HttpClientRequest.post(url)
  const req = yield* HttpClientRequest.bodyJson(
    apiKey ? HttpClientRequest.bearerToken(request, Redacted.value(apiKey)) : request,
    {
      model,
      state: q.state,
      questions: { decision: { type: 'choice', instructions: q.instructions, criteria } },
    },
  )
  const response = yield* HttpClient.execute(req).pipe(
    Effect.timeout('5 seconds'),
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(decodeAnswer),
  )
  if ('success' in response && response.success === false)
    return yield* problem('Decision provider reported failure')
  const payload = 'result' in response ? response.result : response
  const picked = extractChoice(payload.answers.decision, labels)
  if (!picked) return yield* problem('Invalid decision response')
  yield* recordDecisionUsage(decision, payload.usage)
  return { ...picked, source: 'decision' as const }
})

export const decide = Effect.fn('decide')(function* (frame: Schema.JsonObject) {
  const q = yield* decodeQuestion(frame)
  const criteria = Object.fromEntries(q.criteria.map(criterion))
  const labels = Object.keys(criteria)
  const { utility, decision } = yield* slots
  if (!decision) {
    if (!utility) return yield* problem('Configure a decision or utility model')
    return yield* decideWithUtility(q, criteria, labels)
  }
  return yield* decideWithModel(decision, q, criteria, labels).pipe(
    Effect.tapError(error =>
      Effect.logWarning(
        `Decision model ${decision.provider}/${decision.model} failed${utility ? ', falling back to utility model' : ''}`,
        error,
      ),
    ),
    Effect.catch(error => (utility ? decideWithUtility(q, criteria, labels) : Effect.fail(error))),
  )
})
