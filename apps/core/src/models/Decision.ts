/* oxlint-disable eslint/complexity -- Response validation must enforce the provider contract before any decision can be trusted. */
import { Effect, Schema } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'

import {
  ModelAuthError,
  ModelQuotaExhaustedError,
  ModelRateLimitedError,
  ModelRequestError,
  ModelTransportError,
  type Usage,
  UsageReporter,
  zeroUsage,
} from './Types.ts'

export interface DecisionConfig {
  readonly provider: string
  readonly baseUrl: string
  readonly apiKey: string
  readonly model: string
}

interface DecisionCriterion {
  readonly key: string
  readonly description: string
}

export interface DecisionRequest {
  readonly state: string
  readonly instructions: string
  readonly criteria: ReadonlyArray<DecisionCriterion>
}

export interface DecisionResponse {
  readonly choice: string
  readonly probability: number
  readonly usage: Usage | undefined
}

const usageWire = Schema.Struct({
  input_tokens: Schema.optionalKey(Schema.Finite),
  output_tokens: Schema.optionalKey(Schema.Finite),
})

const answersWire = Schema.Struct({
  decision: Schema.Struct({
    choice: Schema.String,
    probabilities: Schema.Record(Schema.String, Schema.Finite),
  }),
})

const payloadWire = Schema.Struct({
  answers: answersWire,
  usage: Schema.optionalKey(usageWire),
})

const decisionReplyWire = Schema.Struct({
  success: Schema.optionalKey(Schema.Boolean),
  result: Schema.optionalKey(payloadWire),
  answers: Schema.optionalKey(answersWire),
  usage: Schema.optionalKey(usageWire),
})

export const isCloudflareAiUrl = (baseUrl: string) => {
  try {
    const url = new URL(baseUrl.trim())
    const path = url.pathname.replace(/\/+$/, '').toLowerCase()
    return (
      url.hostname.toLowerCase() === 'api.cloudflare.com' &&
      path.startsWith('/client/v4/accounts/') &&
      path.endsWith('/ai/run')
    )
  } catch {
    return false
  }
}

export const cloudflareDecisionModels = () =>
  [
    { id: '@cf/cloudflare/clef-flash', contextWindow: 24_576 },
    { id: '@cf/cloudflare/clef', contextWindow: 65_536 },
  ] as const

const resolveEndpoint = (baseUrl: string, model: string) => {
  const trimmed = baseUrl.trim()
  if (isCloudflareAiUrl(trimmed)) {
    const url = new URL(trimmed)
    const modelPath = model.replace(/^\/+/, '')
    const basePath = url.pathname.replace(/\/+$/, '')
    url.pathname = `${basePath}/${modelPath}`
    return {
      endpoint: url.toString(),
      modelField: modelPath.split('/').findLast(part => part !== '') ?? modelPath,
    }
  }
  return { endpoint: trimmed, modelField: model }
}

const statusError = (operation: string, status: number) => {
  const message = `decision provider returned HTTP ${status}`
  if (status === 402) return new ModelQuotaExhaustedError({ operation, message })
  if (status === 429) return new ModelRateLimitedError({ operation, message, retryAfterMs: null })
  if (status === 401 || status === 403) return new ModelAuthError({ operation, message })
  return new ModelRequestError({ operation, message })
}

interface ErrorLike {
  readonly message: string
}

const transportError = (operation: string) => (error: ErrorLike) =>
  new ModelTransportError({
    operation,
    message: error instanceof Error ? error.message : String(error),
  })

const invalid = (operation: string, message: string) =>
  Effect.fail(new ModelRequestError({ operation, message }))

const decideWith = Effect.fn('Models.Decision.decide')(function* (
  config: DecisionConfig,
  http: HttpClient.HttpClient,
  request: DecisionRequest,
) {
  const operation = 'Models.Decision.decide'
  if (request.criteria.length === 0) {
    return yield* invalid(operation, 'decision request needs at least one criterion')
  }
  const { endpoint, modelField } = resolveEndpoint(config.baseUrl, config.model)
  const criteria = Object.fromEntries(
    request.criteria.map(criterion => [criterion.key, criterion.description]),
  )
  let httpRequest = HttpClientRequest.post(endpoint).pipe(HttpClientRequest.acceptJson)
  if (config.apiKey !== '')
    httpRequest = httpRequest.pipe(HttpClientRequest.bearerToken(config.apiKey))
  const withBody = yield* HttpClientRequest.bodyJson(httpRequest, {
    model: modelField,
    state: request.state,
    questions: {
      decision: {
        type: 'choice',
        instructions: request.instructions,
        criteria,
      },
    },
  }).pipe(Effect.mapError(error => new ModelRequestError({ operation, message: error.message })))
  const response = yield* http
    .execute(withBody)
    .pipe(Effect.timeout(2_000), Effect.mapError(transportError(operation)))
  if (response.status < 200 || response.status >= 300) {
    return yield* statusError(operation, response.status)
  }
  const json = yield* response.json.pipe(Effect.mapError(transportError(operation)))
  const reply = yield* Schema.decodeUnknownEffect(decisionReplyWire)(json).pipe(
    Effect.mapError(error => new ModelRequestError({ operation, message: error.message })),
  )
  if (reply.success === false) {
    return yield* invalid(operation, 'decision provider reported failure')
  }
  let directPayload: typeof payloadWire.Type | undefined
  if (reply.answers !== undefined) {
    directPayload =
      reply.usage === undefined
        ? { answers: reply.answers }
        : { answers: reply.answers, usage: reply.usage }
  }
  const payload = reply.result ?? directPayload
  if (payload === undefined) {
    return yield* invalid(operation, 'decision response missing answers.decision')
  }
  const rawChoice = payload.answers.decision.choice
  const canonical = request.criteria.find(
    criterion => criterion.key.toLowerCase() === rawChoice.toLowerCase(),
  )?.key
  if (canonical === undefined) {
    return yield* invalid(operation, `decision response returned unexpected choice: ${rawChoice}`)
  }
  const probabilities = payload.answers.decision.probabilities
  const probability =
    probabilities[rawChoice] ??
    probabilities[canonical] ??
    Object.entries(probabilities).find(
      ([key]) => key.toLowerCase() === canonical.toLowerCase(),
    )?.[1]
  if (probability === undefined || probability < 0 || probability > 1) {
    return yield* invalid(operation, 'decision response missing valid probability in [0, 1]')
  }
  const input = payload.usage?.input_tokens ?? 0
  const output = payload.usage?.output_tokens ?? 0
  const usage =
    payload.usage === undefined
      ? undefined
      : { input, output, cacheRead: 0, cacheWrite: 0, total: input + output }
  return { choice: canonical, probability, usage }
})

export const decisionClient = Effect.fn('Models.Decision.client')(function* (
  config: DecisionConfig,
) {
  const http = yield* HttpClient.HttpClient
  const usage = yield* UsageReporter
  return {
    decide: (request: DecisionRequest) =>
      decideWith(config, http, request).pipe(
        Effect.tap(answer =>
          usage.report({
            kind: 'utility',
            provider: config.provider,
            model: config.model,
            usage: answer.usage ?? zeroUsage,
          }),
        ),
      ),
  }
})
