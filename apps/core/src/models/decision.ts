import { Effect, Predicate, Redacted, Schema } from 'effect'
import { HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'
import { Prompt } from 'effect/ai'
import { credentials, slots, providers } from './models.ts'
import { generate } from './language.ts'
import { json } from '../shared/encoding.ts'
import { problem } from '../shared/services.ts'

const decodeQuestion = Schema.decodeUnknownEffect(
  Schema.Struct({
    state: Schema.String,
    instructions: Schema.String,
    criteria: Schema.Array(
      Schema.Union([
        Schema.String,
        Schema.Struct({ label: Schema.String, description: Schema.String }),
      ]),
    ).check(Schema.isMinLength(2)),
  }),
)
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
})
const decodeAnswer = HttpClientResponse.schemaBodyJson(
  Schema.Union([answer, Schema.Struct({ result: answer })]),
)
const decisionTarget = (url: string, model: string) =>
  url.includes('api.cloudflare.com/')
    ? { model: model.split('/').at(-1), url: url + '/' + model }
    : { model, url }
export const decide = Effect.fn('decide')(function* (frame: Schema.JsonObject) {
  const q = yield* decodeQuestion(frame)
  const criteria = Object.fromEntries(q.criteria.map(criterion))
  const labels = Object.keys(criteria)
  const { utility, decision } = yield* slots
  if (!decision) {
    if (!utility) return yield* problem('Configure a decision or utility model')
    const instructions = q.instructions + '\nReturn only one label from ' + (yield* json(criteria))
    const { output } = yield* generate(
      'utility',
      Prompt.make([
        { role: 'system', content: instructions },
        { role: 'user', content: q.state },
      ]),
    )
    const choice = labels.find(k => k.toLowerCase() === output.text.trim().toLowerCase())
    if (!choice) return yield* problem('Invalid decision label')
    return { choice, probability: null, source: 'utility' }
  }
  const provider = (yield* providers).find(p => p.id === decision.provider)
  if (!provider) return yield* problem('Missing decision provider')
  const { apiUrl, apiKey } = yield* credentials(provider)
  const { model, url } = decisionTarget(apiUrl, decision.model)
  const request = HttpClientRequest.post(url)
  const body = {
    model,
    state: q.state,
    questions: { decision: { type: 'choice', instructions: q.instructions, criteria } },
  }
  const req = yield* HttpClientRequest.bodyJson(
    apiKey ? HttpClientRequest.bearerToken(request, Redacted.value(apiKey)) : request,
    body,
  )
  const response = yield* HttpClient.execute(req).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(decodeAnswer),
  )
  const result = ('result' in response ? response.result : response).answers.decision
  const choice = labels.find(k => k.toLowerCase() === result.choice.toLowerCase())
  const probability = result.probabilities[result.choice]
  if (!choice || probability === undefined) return yield* problem('Invalid decision response')
  return { choice, probability, source: 'decision' }
})
