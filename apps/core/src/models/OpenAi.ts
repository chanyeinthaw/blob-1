/* oxlint-disable eslint/complexity -- Provider wire conversion and SSE state machines are inherently branchy; splitting them further obscures the protocol mapping. */
/* oxlint-disable anti-slop/no-unknown-parameters -- schema-boundary helpers intentionally accept raw provider JSON. */
import {
  Clock,
  Duration,
  Effect,
  Layer,
  Predicate,
  Redacted,
  Ref,
  Result,
  Schedule,
  Schema,
  Stream,
} from 'effect'
import { AiError, LanguageModel, Prompt, Response as AiResponse, Tool, Toolkit } from 'effect/ai'
import { SecureRandom } from 'effect/crypto'
import { OpenAiClient, OpenAiLanguageModel } from '@effect/ai-openai'
import { HttpClient, HttpClientRequest, type HttpClientResponse } from 'effect/http'

import {
  type CompletionChunk,
  type CompletionRequest,
  isQuotaExhausted,
  Llm,
  type LlmClient,
  type LlmError,
  type Message,
  ModelAuthError,
  ModelContextOverflowError,
  ModelQuotaExhaustedError,
  ModelRateLimitedError,
  ModelRefusedError,
  ModelRequestError,
  ModelTransportError,
  type ToolCallRequest,
  type Usage,
  type UsageKind,
  UsageReporter,
  zeroUsage,
} from './Types.ts'

export interface LlmConfig {
  readonly api: 'responses' | 'completions' | 'opencode-go'
  readonly provider: string
  readonly baseUrl: string
  readonly apiKey: string
  readonly model: string
  readonly reasoning?: string
  readonly images: boolean
  readonly kind: UsageKind
}

type JsonObject = Schema.MutableJsonObject

const finiteCount = Schema.optionalKey(Schema.Finite)
const decodeJsonText = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.MutableJson))

const ChatUsageWire = Schema.Struct({
  prompt_tokens: finiteCount,
  completion_tokens: finiteCount,
  total_tokens: finiteCount,
  prompt_tokens_details: Schema.optionalKey(
    Schema.Struct({
      cached_tokens: finiteCount,
      cache_write_tokens: finiteCount,
    }),
  ),
})

const ChatContentWire = Schema.NullOr(
  Schema.Union([
    Schema.String,
    Schema.Array(
      Schema.Struct({
        type: Schema.String,
        text: Schema.optionalKey(Schema.String),
      }),
    ),
  ]),
)

const ChatToolCallWire = Schema.Struct({
  index: Schema.optionalKey(Schema.Finite),
  id: Schema.optionalKey(Schema.String),
  function: Schema.optionalKey(
    Schema.Struct({
      name: Schema.optionalKey(Schema.String),
      arguments: Schema.optionalKey(Schema.String),
    }),
  ),
})

const ChatMessageWire = Schema.Struct({
  role: Schema.optionalKey(Schema.String),
  content: Schema.optionalKey(ChatContentWire),
  refusal: Schema.optionalKey(Schema.String),
  tool_calls: Schema.optionalKey(Schema.Array(ChatToolCallWire)),
})

const ChatChoiceWire = Schema.Struct({
  message: Schema.optionalKey(ChatMessageWire),
  delta: Schema.optionalKey(ChatMessageWire),
  finish_reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

const ChatReplyWire = Schema.Struct({
  choices: Schema.Array(ChatChoiceWire),
  usage: Schema.optionalKey(ChatUsageWire),
})

const decodeJsonTextHoisted = decodeJsonText

const ProviderErrorWire = Schema.Struct({
  message: Schema.optionalKey(Schema.String),
  code: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(
    Schema.Struct({
      message: Schema.optionalKey(Schema.String),
      code: Schema.optionalKey(Schema.String),
    }),
  ),
})

const decodeProviderError = Schema.decodeUnknownOption(ProviderErrorWire)

type ChatReply = typeof ChatReplyWire.Type

interface ClientDeps {
  readonly config: LlmConfig
  readonly http: HttpClient.HttpClient
  readonly usage: UsageReporter['Service']
  readonly hold: Ref.Ref<number>
  readonly responsesModel: LanguageModel.LanguageModel | undefined
}

interface SseEvent {
  readonly event: string
  readonly data: string
}

interface SseParseState {
  readonly buffer: string
  readonly event: string
  readonly data: ReadonlyArray<string>
}

const sseInitial: SseParseState = { buffer: '', event: 'message', data: [] }

const parseSseLines = (input: SseParseState, text: string) => {
  let state = { ...input, data: [...input.data] }
  const events: Array<SseEvent> = []
  let buffer = state.buffer + text
  let newline = buffer.indexOf('\n')
  while (newline !== -1) {
    const line = buffer.slice(0, newline).replace(/\r$/, '')
    buffer = buffer.slice(newline + 1)
    if (line === '') {
      if (state.data.length > 0) {
        events.push({ event: state.event, data: state.data.join('\n') })
      }
      state = { buffer: '', event: 'message', data: [] }
    } else if (!line.startsWith(':')) {
      const colon = line.indexOf(':')
      const field = colon === -1 ? line : line.slice(0, colon)
      let value = colon === -1 ? '' : line.slice(colon + 1)
      if (value.startsWith(' ')) value = value.slice(1)
      if (field === 'event') {
        state = { ...state, event: value }
      } else if (field === 'data') {
        state = { ...state, data: [...state.data, value] }
      }
    }
    newline = buffer.indexOf('\n')
  }
  return [{ ...state, buffer }, events] as const
}

const finishSse = (input: SseParseState) => {
  const events: Array<SseEvent> = []
  let state = input
  if (state.buffer.length > 0) {
    const [next, parsed] = parseSseLines({ ...state, buffer: '' }, `${state.buffer}\n`)
    state = next
    events.push(...parsed)
  }
  if (state.data.length > 0) {
    events.push({ event: state.event, data: state.data.join('\n') })
  }
  return events
}

const sseEvents = <E, R>(stream: Stream.Stream<Uint8Array, E, R>) => {
  const decoder = new TextDecoder()
  return stream.pipe(
    Stream.map(bytes => decoder.decode(bytes, { stream: true })),
    Stream.mapAccum(() => sseInitial, parseSseLines, {
      onHalt: state => {
        const [next, events] = parseSseLines(state, decoder.decode())
        return [...events, ...finishSse(next)]
      },
    }),
  )
}

const overflow =
  /(?:prompt (?:is )?too long|prompt exceeds max length|request_too_large|input is too long for requested model|exceeds the context window|exceeds (?:the )?(?:model'?s )?maximum context length(?: of [\d,]+ tokens?|\s*\([\d,]+\))|context window exceeded|input token count.*exceeds the maximum|maximum prompt length is \d+|reduce the length of the messages|maximum context length is \d+ tokens|exceeds (?:the )?maximum allowed input length of [\d,]+ tokens?|input \(\d+ tokens\) is longer than the model'?s context length \(\d+ tokens\)|exceeds the limit of \d+|exceeds the available context size|greater than the context length|context window exceeds limit|exceeded model token limit|too large for model with \d+ maximum context length|prompt has [\d,]+ tokens?, but the configured context size is [\d,]+ tokens?|model_context_window_exceeded|prompt too long; exceeded (?:max )?context length|range of input length should be|context[_ ]length[_ ]exceeded|too many tokens|token limit exceeded)/i
const nonOverflow = /^(?:Throttling error|Service unavailable):|rate limit|too many requests/i
const retryText =
  /(?:try again|retry)(?:\s+after|\s+in)\s+(\d+(?:\.\d+)?)\s*(milliseconds?|msecs?|ms|seconds?|secs?|s)\b/i

const scrub = (text: string, secrets: ReadonlyArray<string>) => {
  let clean = text
  for (const secret of secrets) {
    if (secret !== '') clean = clean.replaceAll(secret, '***')
  }
  return clean
}

const replaceMessage = (error: LlmError, message: string) => {
  switch (error._tag) {
    case 'ModelRequestError':
      return new ModelRequestError({ ...error, message })
    case 'ModelContextOverflowError':
      return new ModelContextOverflowError({ ...error, message })
    case 'ModelRefusedError':
      return new ModelRefusedError({ ...error, message })
    case 'ModelRateLimitedError':
      return new ModelRateLimitedError({ ...error, message })
    case 'ModelQuotaExhaustedError':
      return new ModelQuotaExhaustedError({ ...error, message })
    case 'ModelAuthError':
      return new ModelAuthError({ ...error, message })
    case 'ModelTransportError':
      return new ModelTransportError({ ...error, message })
  }
}

const classifyError = (
  operation: string,
  text: string,
  status: number | null,
  retryAfterMs: number | null,
  secrets: ReadonlyArray<string>,
) => {
  const lower = text.toLowerCase()
  let error: LlmError
  if (
    status === 402 ||
    ['insufficient_quota', 'exceeded your current quota', 'credit balance'].some(term =>
      lower.includes(term),
    )
  ) {
    error = new ModelQuotaExhaustedError({ operation, message: text })
  } else if (
    status === 429 ||
    ['rate limit', 'too many requests', 'throttl', 'quota exceeded for requests'].some(term =>
      lower.includes(term),
    )
  ) {
    const match = retryText.exec(text)
    const parsed = match?.[1] === undefined ? null : Number.parseFloat(match[1])
    const fromText =
      match === null || parsed === null || !Number.isFinite(parsed)
        ? null
        : Math.round(parsed * (match[2]?.toLowerCase().startsWith('m') === true ? 1 : 1000))
    error = new ModelRateLimitedError({
      operation,
      message: text,
      retryAfterMs: retryAfterMs ?? fromText,
    })
  } else if (
    status === 401 ||
    status === 403 ||
    ['invalid_api_key', 'incorrect api key', 'authentication', 'unauthorized', 'forbidden'].some(
      term => lower.includes(term),
    )
  ) {
    error = new ModelAuthError({ operation, message: text })
  } else if (status === 413 || (!nonOverflow.test(text) && overflow.test(text))) {
    error = new ModelContextOverflowError({ operation, message: text })
  } else if (['content_filter', 'content_policy_violation'].some(code => lower.includes(code))) {
    error = new ModelRefusedError({ operation, message: text })
  } else {
    error = new ModelRequestError({ operation, message: text })
  }
  return replaceMessage(error, scrub(text, secrets))
}

const aiErrorToLlm = (
  operation: string,
  error: AiError.AiError,
  secrets: ReadonlyArray<string>,
) => {
  const reason = error.reason
  const body = 'http' in reason ? reason.http?.body : undefined
  const description = 'description' in reason ? reason.description : undefined
  const text = body ?? description ?? reason.message ?? error.message
  const status = 'http' in reason ? (reason.http?.response?.status ?? null) : null
  switch (reason._tag) {
    case 'RateLimitError': {
      const durationMs = error.retryAfter === undefined ? null : Duration.toMillis(error.retryAfter)
      const retryAfterMs =
        durationMs === null || !Number.isFinite(durationMs) ? null : Math.round(durationMs)
      if (body !== undefined) {
        return classifyError(operation, text, status ?? 429, retryAfterMs, secrets)
      }
      return replaceMessage(
        new ModelRateLimitedError({ operation, message: text, retryAfterMs }),
        scrub(text, secrets),
      )
    }
    case 'QuotaExhaustedError':
      return replaceMessage(
        new ModelQuotaExhaustedError({ operation, message: text }),
        scrub(text, secrets),
      )
    case 'AuthenticationError':
      return replaceMessage(new ModelAuthError({ operation, message: text }), scrub(text, secrets))
    case 'ContentPolicyError':
      return replaceMessage(
        new ModelRefusedError({ operation, message: text }),
        scrub(text, secrets),
      )
    case 'NetworkError':
      return replaceMessage(
        new ModelTransportError({ operation, message: text }),
        scrub(text, secrets),
      )
    default:
      return classifyError(operation, text, status, null, secrets)
  }
}

interface ErrorLike {
  readonly message: string
}

const requestError = (operation: string, error: ErrorLike) =>
  new ModelRequestError({
    operation,
    message: error instanceof Error ? error.message : String(error),
  })

const transportError = (operation: string, secrets: ReadonlyArray<string>) => (error: ErrorLike) =>
  new ModelTransportError({
    operation,
    message: scrub(error instanceof Error ? error.message : String(error), secrets),
  })

const schemaError = (operation: string) => (error: ErrorLike) => requestError(operation, error)

const parseJsonText = (operation: string, label: string, text: string) =>
  decodeJsonText(text).pipe(
    Effect.mapError(
      error =>
        new ModelRequestError({
          operation,
          message: `invalid ${label}: ${error.message}`,
        }),
    ),
  )

const validateToolName = (operation: string, name: string) =>
  name === ''
    ? Effect.fail(new ModelRequestError({ operation, message: 'a tool name cannot be empty' }))
    : Effect.void

const supportedImageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

const imageDataUrl = (image: { readonly mime: string; readonly data: Uint8Array }) => {
  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < image.data.length; offset += chunkSize) {
    binary += String.fromCharCode(...image.data.subarray(offset, offset + chunkSize))
  }
  return `data:${image.mime};base64,${btoa(binary)}`
}

const fileList = (tag: string, files: ReadonlyArray<string>) =>
  files.length === 0 ? '' : `\n\n<${tag}>\n${files.join('\n')}\n</${tag}>`

const summaryText = (
  text: string,
  readFiles: ReadonlyArray<string>,
  modifiedFiles: ReadonlyArray<string>,
) => {
  return `The conversation history before this point was compacted into the following summary:\n\n<summary>\n${text}${fileList('read-files', readFiles)}${fileList('modified-files', modifiedFiles)}\n</summary>`
}

const messageText = (messages: ReadonlyArray<Message>, index: number, message: Message) => {
  const text =
    message.type === 'summary'
      ? summaryText(message.text, message.readFiles, message.modifiedFiles)
      : message.type === 'user'
        ? message.text
        : ''
  const next = messages[index + 1]
  return next?.type === 'user' || next?.type === 'summary' ? `${text}\n\n` : text
}

const validateImages = Effect.fnUntraced(function* (
  operation: string,
  config: LlmConfig,
  images: ReadonlyArray<{ readonly mime: string }>,
) {
  if (images.length > 0 && !config.images) {
    return yield* new ModelRequestError({
      operation,
      message: `model ${config.model} does not support images`,
    })
  }
  const unsupported = images.find(image => !supportedImageTypes.has(image.mime))
  if (unsupported !== undefined) {
    return yield* new ModelRequestError({
      operation,
      message: `unsupported image type: ${unsupported.mime}`,
    })
  }
})

const toolParameters = Effect.fnUntraced(function* (operation: string, request: CompletionRequest) {
  const tools: Array<JsonObject> = []
  for (const tool of request.tools) {
    yield* validateToolName(operation, tool.name)
    const parameters = yield* parseJsonText(
      operation,
      `schema for tool ${tool.name}`,
      tool.inputSchema,
    )
    tools.push({ name: tool.name, description: tool.description, parameters })
  }
  return tools
})

const reasoningEffort = (config: LlmConfig) => {
  if (config.reasoning === undefined) return undefined
  return config.reasoning === 'off' ? 'none' : config.reasoning
}

const endpoint = (config: LlmConfig) => {
  const base = config.baseUrl.replace(/\/+$/, '')
  if (config.api === 'responses') return `${base}/responses`
  if (config.api === 'opencode-go') return `${base}/openai/v1/chat/completions`
  return `${base}/chat/completions`
}

const openAiReasoningEffort = (effort: string) => {
  switch (effort) {
    case 'none':
    case 'minimal':
    case 'low':
    case 'medium':
    case 'high':
    case 'xhigh':
    case 'max':
      return effort
    default:
      return undefined
  }
}

const responsesRequestConfig = Effect.fnUntraced(function* (
  operation: string,
  config: LlmConfig,
  request: CompletionRequest,
) {
  const effort = reasoningEffort(config)
  const validEffort = effort === undefined ? undefined : openAiReasoningEffort(effort)
  if (effort !== undefined && validEffort === undefined) {
    return yield* new ModelRequestError({
      operation,
      message: `invalid OpenAI Responses reasoning effort: ${effort}`,
    })
  }
  return {
    instructions: request.system === '' ? undefined : request.system,
    prompt_cache_key: request.cacheKey,
    reasoning: validEffort === undefined ? undefined : { effort: validEffort },
    reasoningModel: false,
    strictJsonSchema: false,
  }
})

const encodeUnknownJsonText = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

const decodeJsonObjectText = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.MutableJson)),
)

const randomSession = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom
  return yield* random.uuidV4()
}).pipe(Effect.provide(SecureRandom.layerWebCrypto))

const dynamicClientTool = (name: string, description: string, parameters: JsonObject) =>
  Tool.dynamic(name, { description, parameters, execution: 'client' })

type DynamicClientTool = ReturnType<typeof dynamicClientTool>

const prepareResponsesPrompt = Effect.fnUntraced(function* (
  config: LlmConfig,
  request: CompletionRequest,
) {
  const operation = 'Models.Responses.encode'
  const messages: Array<Prompt.Message> = []

  for (const [index, message] of request.messages.entries()) {
    switch (message.type) {
      case 'summary':
      case 'user':
        messages.push(
          Prompt.userMessage({
            content: [Prompt.textPart({ text: messageText(request.messages, index, message) })],
          }),
        )
        break
      case 'assistant':
        messages.push(
          Prompt.assistantMessage({
            content: [
              Prompt.textPart({
                text: message.text,
                options: { openai: { itemId: `msg_rig_${index}` } },
              }),
            ],
          }),
        )
        break
      case 'tool-call': {
        yield* validateToolName(operation, message.name)
        const params = yield* parseJsonText(
          operation,
          `arguments for tool ${message.name}`,
          message.arguments,
        )
        messages.push(
          Prompt.assistantMessage({
            content: [
              Prompt.toolCallPart({
                id: message.id,
                name: message.name,
                params,
                providerExecuted: false,
              }),
            ],
          }),
        )
        break
      }
      case 'tool-result': {
        yield* validateToolName(operation, message.name)
        yield* validateImages(operation, config, message.images)
        const output = [
          Prompt.textPart({ text: message.content }),
          ...message.images.map(image =>
            Prompt.filePart({ mediaType: image.mime, data: image.data }),
          ),
        ]
        const result =
          message.images.length === 0
            ? Prompt.toolResultPart({
                id: message.id,
                name: message.name,
                isFailure: false,
                result: message.content,
                providerExecuted: false,
                options: { openai: { status: 'completed' } },
              })
            : Prompt.toolResultPart({
                id: message.id,
                name: message.name,
                isFailure: false,
                result: message.content,
                modelOutput: output,
                providerExecuted: false,
                options: { openai: { status: 'completed' } },
              })
        messages.push(Prompt.toolMessage({ content: [result] }))
        break
      }
    }
  }

  if (messages.length === 0) {
    return yield* new ModelRequestError({
      operation,
      message: 'OpenAI Responses request input must contain at least one item',
    })
  }

  const tools: Array<DynamicClientTool> = []
  for (const tool of request.tools) {
    yield* validateToolName(operation, tool.name)
    const parameters = yield* decodeJsonObjectText(tool.inputSchema).pipe(
      Effect.mapError(
        error =>
          new ModelRequestError({
            operation,
            message: `invalid schema for tool ${tool.name}: ${error.message}`,
          }),
      ),
    )
    tools.push(dynamicClientTool(tool.name, tool.description, parameters))
  }

  return { messages, toolkit: Toolkit.make(...tools) }
})

const buildChatBody = Effect.fnUntraced(function* (
  config: LlmConfig,
  request: CompletionRequest,
  stream: boolean,
) {
  const operation = 'Models.ChatCompletions.encode'
  const messages: Array<JsonObject> = []
  if (request.system !== '') {
    messages.push({ role: 'system', content: request.system })
  }

  for (const [index, message] of request.messages.entries()) {
    switch (message.type) {
      case 'summary':
      case 'user':
        messages.push({ role: 'user', content: messageText(request.messages, index, message) })
        break
      case 'assistant':
        messages.push({ role: 'assistant', content: message.text })
        break
      case 'tool-call': {
        yield* validateToolName(operation, message.name)
        yield* parseJsonText(operation, `arguments for tool ${message.name}`, message.arguments)
        const call = {
          id: message.id,
          type: 'function',
          function: { name: message.name, arguments: message.arguments },
        }
        const last = messages[messages.length - 1]
        if (last?.['role'] === 'assistant') {
          const calls = last['tool_calls']
          last['tool_calls'] = Array.isArray(calls) ? [...calls, call] : [call]
        } else {
          messages.push({ role: 'assistant', tool_calls: [call] })
        }
        break
      }
      case 'tool-result': {
        yield* validateToolName(operation, message.name)
        yield* validateImages(operation, config, message.images)
        const content =
          message.images.length === 0
            ? message.content
            : [
                { type: 'text', text: message.content },
                ...message.images.map(image => ({
                  type: 'image_url',
                  image_url: { url: imageDataUrl(image) },
                })),
              ]
        messages.push({ role: 'tool', tool_call_id: message.id, content })
        break
      }
    }
  }

  if (messages.length === 0) {
    return yield* new ModelRequestError({
      operation,
      message:
        'OpenAI Chat Completions request has no provider-compatible messages after conversion',
    })
  }

  const tools = yield* toolParameters(operation, request)
  const body: JsonObject = {
    model: config.model,
    messages,
  }
  if (tools.length > 0) {
    body['tools'] = tools.map(tool => ({ type: 'function', function: tool }))
  }
  const effort = reasoningEffort(config)
  if (effort !== undefined) body['reasoning_effort'] = effort
  if (stream) {
    body['stream'] = true
    body['stream_options'] = { include_usage: true }
  }
  return body
})

const makeHttpRequest = Effect.fnUntraced(function* (
  config: LlmConfig,
  body: JsonObject,
  session: string | undefined,
) {
  const operation = 'Models.encodeRequest'
  let request = HttpClientRequest.post(endpoint(config)).pipe(HttpClientRequest.acceptJson)
  if (config.apiKey !== '') request = request.pipe(HttpClientRequest.bearerToken(config.apiKey))
  if (session !== undefined)
    request = HttpClientRequest.setHeader(request, 'x-opencode-session', session)
  return yield* HttpClientRequest.bodyJson(request, body).pipe(
    Effect.mapError(
      error =>
        new ModelRequestError({
          operation,
          message: error.message,
        }),
    ),
  )
})

const retryAfterHeaderMs = (header: string | undefined, now: number) => {
  if (header === undefined) return null
  const seconds = Number.parseFloat(header)
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000))
  const date = Date.parse(header)
  return Number.isNaN(date) ? null : Math.max(0, date - now)
}

const executeRequest = Effect.fnUntraced(function* (
  deps: ClientDeps,
  request: HttpClientRequest.HttpClientRequest,
  session: string | undefined,
  operation: string,
) {
  const secrets = [deps.config.apiKey, ...(session === undefined ? [] : [session])]
  const response = yield* deps.http
    .execute(request)
    .pipe(Effect.mapError(transportError(operation, secrets)))
  if (response.status >= 200 && response.status < 300) return response
  const text = yield* response.text.pipe(Effect.mapError(transportError(operation, secrets)))
  const now = yield* Clock.currentTimeMillis
  return yield* classifyError(
    operation,
    text || `provider returned HTTP ${response.status}`,
    response.status,
    retryAfterHeaderMs(response.headers['retry-after'], now),
    secrets,
  )
})

const waitForHold = Effect.fnUntraced(function* (hold: Ref.Ref<number>) {
  const holdUntil = yield* Ref.get(hold)
  const now = yield* Clock.currentTimeMillis
  if (holdUntil > now) yield* Effect.sleep(holdUntil - now)
})

const streamWithRateLimit = <A>(
  deps: ClientDeps,
  stream: Stream.Stream<A, LlmError>,
  canRetry: () => boolean,
) => {
  const schedule = Schedule.recurs(7).pipe(
    Schedule.setInputType<LlmError>(),
    Schedule.while(({ input }) => input._tag === 'ModelRateLimitedError' && canRetry()),
    Schedule.modifyDelay(({ input, now, attempt }) =>
      Effect.gen(function* () {
        const fallback = Math.min(1000 * 2 ** (attempt - 1), 60_000)
        const delay = Math.min(
          input._tag === 'ModelRateLimitedError' ? (input.retryAfterMs ?? fallback) : fallback,
          300_000,
        )
        yield* Ref.update(deps.hold, current => Math.max(current, now + delay))
        return Duration.millis(delay)
      }),
    ),
  )
  return Stream.unwrap(
    Effect.gen(function* () {
      yield* waitForHold(deps.hold)
      return stream
    }),
  ).pipe(Stream.retry(schedule))
}

const sendWithRateLimit = Effect.fnUntraced(function* <A>(
  deps: ClientDeps,
  effect: Effect.Effect<A, LlmError>,
) {
  for (let attempt = 1; ; attempt += 1) {
    const holdUntil = yield* Ref.get(deps.hold)
    const now = yield* Clock.currentTimeMillis
    if (holdUntil > now) yield* Effect.sleep(holdUntil - now)
    const result = yield* effect.pipe(Effect.result)
    if (Result.isSuccess(result)) return result.success
    const error = result.failure
    if (error._tag !== 'ModelRateLimitedError' || attempt >= 8) {
      return yield* error
    }
    const delay = Math.min(
      error.retryAfterMs ?? Math.min(1000 * 2 ** (attempt - 1), 60_000),
      300_000,
    )
    const failedAt = yield* Clock.currentTimeMillis
    const retryAt = failedAt + delay
    yield* Ref.update(deps.hold, current => Math.max(current, retryAt))
  }
})

const usageValue = (
  input: number | undefined,
  output: number | undefined,
  cacheRead: number | undefined,
  cacheWrite: number | undefined,
  total: number | undefined,
) => {
  const usage = {
    input: input ?? 0,
    output: output ?? 0,
    cacheRead: cacheRead ?? 0,
    cacheWrite: cacheWrite ?? 0,
    total: total ?? 0,
  }
  return Object.values(usage).some(count => count !== 0) ? usage : undefined
}

const aiUsage = (usage: AiResponse.Usage) =>
  usageValue(
    usage.inputTokens.total,
    usage.outputTokens.total,
    usage.inputTokens.cacheRead,
    usage.inputTokens.cacheWrite,
    usage.inputTokens.total !== undefined && usage.outputTokens.total !== undefined
      ? usage.inputTokens.total + usage.outputTokens.total
      : usage.inputTokens.total,
  )

const chatUsage = (usage: ChatReply['usage']) =>
  usage === undefined
    ? undefined
    : usageValue(
        usage.prompt_tokens,
        usage.completion_tokens,
        usage.prompt_tokens_details?.cached_tokens,
        usage.prompt_tokens_details?.cache_write_tokens,
        usage.total_tokens,
      )

const malformed = (operation: string, message: string) =>
  Effect.fail(new ModelRequestError({ operation, message }))

const completionFromGenerated = Effect.fnUntraced(function* <
  Tools extends Record<string, Tool.Any>,
>(operation: string, generated: LanguageModel.GenerateTextResponse<Tools, 'deferred'>) {
  for (const part of generated.content) {
    if (part.type === 'text') {
      const refusal = part.metadata.openai?.refusal
      if (Predicate.isString(refusal)) {
        return yield* new ModelRefusedError({ operation, message: refusal })
      }
    }
  }
  if (generated.finishReason === 'content-filter') {
    return yield* new ModelRefusedError({
      operation,
      message: 'provider finish_reason: content_filter',
    })
  }
  const toolCalls: Array<ToolCallRequest> = []
  for (const call of generated.toolCalls) {
    const argumentsText = yield* encodeUnknownJsonText(call.params).pipe(
      Effect.mapError(schemaError(operation)),
    )
    toolCalls.push({ id: call.id, name: call.name, arguments: argumentsText })
  }
  return {
    text: generated.text,
    toolCalls,
    usage: aiUsage(generated.usage),
  }
})

const completeResponses = Effect.fnUntraced(function* (
  deps: ClientDeps,
  request: CompletionRequest,
) {
  const operation = 'Models.complete'
  const model = deps.responsesModel
  if (model === undefined) {
    return yield* new ModelRequestError({
      operation,
      message: 'Responses language model was not initialized',
    })
  }
  const attempt = Effect.gen(function* () {
    const prepared = yield* prepareResponsesPrompt(deps.config, request)
    const requestConfig = yield* responsesRequestConfig(operation, deps.config, request)
    const generated = yield* model
      .generateText({
        prompt: prepared.messages,
        toolkit: prepared.toolkit,
        disableToolCallResolution: true,
        toolCallValidation: 'deferred',
      })
      .pipe(
        Effect.provideService(OpenAiLanguageModel.Config, requestConfig),
        Effect.mapError(error => aiErrorToLlm(operation, error, [deps.config.apiKey])),
      )
    return yield* completionFromGenerated(operation, generated)
  })
  const completion = yield* sendWithRateLimit(deps, attempt)
  yield* reportUsage(deps, request, completion.usage)
  return completion
})

const chatText = (content: typeof ChatContentWire.Type | undefined) => {
  if (content === undefined || content === null) return ''
  if (Predicate.isString(content)) return content
  return content.map(part => (part.type === 'text' ? (part.text ?? '') : '')).join('')
}

const completionFromChat = Effect.fnUntraced(function* (operation: string, reply: ChatReply) {
  const choice = reply.choices[0]
  if (choice?.message === undefined) {
    return yield* malformed(operation, 'Chat Completions reply contains no first choice message')
  }
  if (choice.finish_reason === 'content_filter' || choice.message.refusal !== undefined) {
    return yield* new ModelRefusedError({
      operation,
      message: choice.message.refusal ?? 'provider finish_reason: content_filter',
    })
  }
  const toolCalls: Array<ToolCallRequest> = []
  for (const call of choice.message.tool_calls ?? []) {
    if (
      call.id === undefined ||
      call.function?.name === undefined ||
      call.function.arguments === undefined
    ) {
      return yield* malformed(operation, 'Chat Completions reply contains a malformed tool call')
    }
    toolCalls.push({ id: call.id, name: call.function.name, arguments: call.function.arguments })
  }
  return {
    text: chatText(choice.message.content),
    toolCalls,
    usage: chatUsage(reply.usage),
  }
})

const reportUsage = (deps: ClientDeps, request: CompletionRequest, usage: Usage | undefined) =>
  deps.usage.report({
    kind: request.kind ?? deps.config.kind,
    provider: deps.config.provider,
    model: deps.config.model,
    usage: usage ?? zeroUsage,
  })

const reportSeenStreamUsage = (
  deps: ClientDeps,
  request: CompletionRequest,
  usage: Usage | undefined,
) => (usage === undefined ? Effect.void : reportUsage(deps, request, usage))

const decodeResponseJson = <A, I>(
  operation: string,
  schema: Schema.Codec<A, I, never, never>,
  json: unknown,
) => Schema.decodeUnknownEffect(schema)(json).pipe(Effect.mapError(schemaError(operation)))

const completeWith = Effect.fn('Models.complete')(function* (
  deps: ClientDeps,
  request: CompletionRequest,
) {
  if (deps.config.api === 'responses') return yield* completeResponses(deps, request)
  const operation = 'Models.complete'
  const session =
    deps.config.api === 'opencode-go' ? (request.cacheKey ?? (yield* randomSession)) : undefined
  const body = yield* buildChatBody(deps.config, request, false)
  const httpRequest = yield* makeHttpRequest(deps.config, body, session)
  const response = yield* sendWithRateLimit(
    deps,
    executeRequest(deps, httpRequest, session, operation),
  )
  const secrets = [deps.config.apiKey, ...(session === undefined ? [] : [session])]
  const json = yield* response.json.pipe(Effect.mapError(transportError(operation, secrets)))
  const completion = yield* decodeResponseJson(operation, ChatReplyWire, json).pipe(
    Effect.flatMap(reply => completionFromChat(operation, reply)),
  )
  yield* reportUsage(deps, request, completion.usage)
  return completion
})

const parseSseJson = (operation: string) => (event: SseEvent) =>
  event.data === '[DONE]'
    ? Effect.succeed({ done: true, json: null })
    : decodeJsonTextHoisted(event.data).pipe(
        Effect.map(json => ({ done: false, json })),
        Effect.mapError(
          error =>
            new ModelRequestError({
              operation,
              message: `invalid provider stream JSON: ${error.message}`,
            }),
        ),
      )

const providerErrorMessage = (json: unknown, fallback: string) => {
  const decoded = decodeProviderError(json)
  if (decoded._tag !== 'Some') return fallback
  const nested = decoded.value.error
  const message = nested?.message ?? decoded.value.message
  if (message === undefined) return fallback
  const code = nested?.code ?? decoded.value.code
  return code !== undefined && !message.toLowerCase().includes(code.toLowerCase())
    ? `${code}: ${message}`
    : message
}

interface MutableToolCallDelta {
  type: 'tool-call-delta'
  index: number
  argumentsDelta: string
  id?: string
  name?: string
}

interface ChatAggregate {
  text: string
  calls: Array<{ id: string | undefined; name: string | undefined; arguments: string } | undefined>
  usage: Usage | undefined
  finished: boolean
}

const chatStreamResponse = (
  deps: ClientDeps,
  response: HttpClientResponse.HttpClientResponse,
  request: CompletionRequest,
  operation: string,
  secrets: ReadonlyArray<string>,
) => {
  const aggregate: ChatAggregate = { text: '', calls: [], usage: undefined, finished: false }
  const events = response.stream.pipe(
    Stream.mapError(transportError(operation, secrets)),
    sseEvents,
    Stream.mapEffect(parseSseJson(operation)),
    Stream.mapAccumEffect(
      () => aggregate,
      (state, parsed) => {
        if (parsed.done) return Effect.succeed([state, []] as const)
        return Effect.gen(function* () {
          const chunk = yield* decodeResponseJson(operation, ChatReplyWire, parsed.json)
          const out: Array<CompletionChunk> = []
          if (chunk.usage !== undefined) state.usage = chatUsage(chunk.usage)
          for (const choice of chunk.choices) {
            if (choice.finish_reason === 'content_filter') {
              return yield* new ModelRefusedError({
                operation,
                message: 'provider finish_reason: content_filter',
              })
            }
            if (choice.finish_reason !== undefined && choice.finish_reason !== null)
              state.finished = true
            const delta = choice.delta
            if (delta === undefined) continue
            if (delta.refusal !== undefined) {
              return yield* new ModelRefusedError({ operation, message: delta.refusal })
            }
            const text = chatText(delta.content)
            if (text !== '') {
              state.text += text
              out.push({ type: 'text-delta', text })
            }
            for (const call of delta.tool_calls ?? []) {
              const index = call.index ?? 0
              const current = state.calls[index] ?? {
                id: undefined,
                name: undefined,
                arguments: '',
              }
              if (call.id !== undefined) current.id = call.id
              if (call.function?.name !== undefined) {
                current.name = (current.name ?? '') + call.function.name
              }
              const argumentsDelta = call.function?.arguments ?? ''
              current.arguments += argumentsDelta
              state.calls[index] = current
              const deltaChunk: MutableToolCallDelta = {
                type: 'tool-call-delta',
                index,
                argumentsDelta,
              }
              if (call.id !== undefined) deltaChunk.id = call.id
              if (call.function?.name !== undefined) deltaChunk.name = call.function.name
              out.push(deltaChunk)
            }
          }
          return [state, out] as const
        })
      },
    ),
  )
  const final = Stream.suspend(() => {
    if (!aggregate.finished) {
      return Stream.fail(
        new ModelRequestError({
          operation,
          message: 'Chat Completions stream ended without finish_reason',
        }),
      )
    }
    if (
      aggregate.calls.some(
        call => call === undefined || call.id === undefined || call.name === undefined,
      )
    ) {
      return Stream.fail(
        new ModelRequestError({
          operation,
          message: 'Chat Completions stream ended with an incomplete tool call',
        }),
      )
    }
    const toolCalls = aggregate.calls.flatMap(call =>
      call === undefined || call.id === undefined || call.name === undefined
        ? []
        : [{ id: call.id, name: call.name, arguments: call.arguments }],
    )
    return Stream.make({
      type: 'done' as const,
      response: {
        text: aggregate.text,
        toolCalls,
        usage: aggregate.usage,
      },
    })
  })
  return events.pipe(
    Stream.concat(final),
    Stream.onError(() => reportSeenStreamUsage(deps, request, aggregate.usage)),
    Stream.onEnd(Effect.suspend(() => reportUsage(deps, request, aggregate.usage))),
  )
}

interface ResponsesAggregate {
  text: string
  calls: Map<
    string,
    { index: number; id: string | undefined; name: string | undefined; arguments: string }
  >
  usage: Usage | undefined
  completed: boolean
}

const responsesToolCalls = (calls: ResponsesAggregate['calls']) =>
  Array.from(calls.values()).flatMap(call =>
    call.id === undefined || call.name === undefined
      ? []
      : [{ id: call.id, name: call.name, arguments: call.arguments }],
  )

const streamResponses = (deps: ClientDeps, request: CompletionRequest) => {
  const operation = 'Models.stream'
  const aggregate: ResponsesAggregate = {
    text: '',
    calls: new Map(),
    usage: undefined,
    completed: false,
  }
  let streamError: LlmError | undefined
  let started = false
  const source = Stream.unwrap(
    Effect.gen(function* () {
      const model = deps.responsesModel
      if (model === undefined) {
        return yield* new ModelRequestError({
          operation,
          message: 'Responses language model was not initialized',
        })
      }
      const prepared = yield* prepareResponsesPrompt(deps.config, request)
      const requestConfig = yield* responsesRequestConfig(operation, deps.config, request)
      return model
        .streamText({
          prompt: prepared.messages,
          toolkit: prepared.toolkit,
          disableToolCallResolution: true,
          toolCallValidation: 'deferred',
        })
        .pipe(
          Stream.provideService(OpenAiLanguageModel.Config, requestConfig),
          Stream.mapError(error => aiErrorToLlm(operation, error, [deps.config.apiKey])),
        )
    }),
  )
  const events = source.pipe(
    Stream.mapEffect(part =>
      Effect.gen(function* () {
        started = true
        const out: Array<CompletionChunk> = []
        switch (part.type) {
          case 'text-delta':
            aggregate.text += part.delta
            out.push({ type: 'text-delta', text: part.delta })
            break
          case 'text-end': {
            const refusal = part.metadata.openai?.refusal
            if (Predicate.isString(refusal)) {
              return yield* new ModelRefusedError({ operation, message: refusal })
            }
            break
          }
          case 'tool-params-start':
            if (!aggregate.calls.has(part.id)) {
              aggregate.calls.set(part.id, {
                index: aggregate.calls.size,
                id: part.id,
                name: part.name,
                arguments: '',
              })
            }
            break
          case 'tool-params-delta': {
            const current = aggregate.calls.get(part.id) ?? {
              index: aggregate.calls.size,
              id: part.id,
              name: undefined,
              arguments: '',
            }
            current.arguments += part.delta
            aggregate.calls.set(part.id, current)
            out.push({
              type: 'tool-call-delta',
              index: current.index,
              argumentsDelta: part.delta,
              id: part.id,
            })
            break
          }
          case 'tool-call': {
            const current = aggregate.calls.get(part.id) ?? {
              index: aggregate.calls.size,
              id: part.id,
              name: part.name,
              arguments: '',
            }
            current.id = part.id
            current.name = part.name
            if (current.arguments === '') {
              current.arguments = yield* encodeUnknownJsonText(part.params).pipe(
                Effect.mapError(schemaError(operation)),
              )
            }
            aggregate.calls.set(part.id, current)
            break
          }
          case 'error': {
            const text = providerErrorMessage(part.error, 'provider stream error')
            streamError = classifyError(operation, text, null, null, [deps.config.apiKey])
            break
          }
          case 'finish': {
            aggregate.completed = true
            aggregate.usage = aiUsage(part.usage)
            if (part.reason === 'content-filter') {
              return yield* new ModelRefusedError({
                operation,
                message: 'provider finish_reason: content_filter',
              })
            }
            if (part.reason === 'error') {
              return yield* (
                streamError ??
                new ModelRequestError({ operation, message: 'provider stream error' })
              )
            }
            out.push({
              type: 'done',
              response: {
                text: aggregate.text,
                toolCalls: responsesToolCalls(aggregate.calls),
                usage: aggregate.usage,
              },
            })
            break
          }
        }
        return out
      }),
    ),
    Stream.flattenIterable,
  )
  const missingTerminal = Stream.suspend(() =>
    aggregate.completed
      ? Stream.empty
      : streamError !== undefined
        ? Stream.fail(streamError)
        : Stream.fail(
            new ModelRequestError({
              operation,
              message: 'Responses stream ended without response.completed or response.incomplete',
            }),
          ),
  )
  const adapted = events.pipe(
    Stream.concat(missingTerminal),
    Stream.onError(() => reportSeenStreamUsage(deps, request, aggregate.usage)),
    Stream.onEnd(Effect.suspend(() => reportUsage(deps, request, aggregate.usage))),
  )
  return streamWithRateLimit(deps, adapted, () => !started)
}

const streamWith = (deps: ClientDeps, request: CompletionRequest) => {
  if (deps.config.api === 'responses') return streamResponses(deps, request)
  const operation = 'Models.stream'
  return Stream.unwrap(
    Effect.gen(function* () {
      const session =
        deps.config.api === 'opencode-go' ? (request.cacheKey ?? (yield* randomSession)) : undefined
      const body = yield* buildChatBody(deps.config, request, true)
      const httpRequest = yield* makeHttpRequest(deps.config, body, session)
      const response = yield* sendWithRateLimit(
        deps,
        executeRequest(deps, httpRequest, session, operation),
      )
      const secrets = [deps.config.apiKey, ...(session === undefined ? [] : [session])]
      return chatStreamResponse(deps, response, request, operation, secrets)
    }),
  )
}

type CreateResponseInput = Parameters<OpenAiClient.Service['createResponse']>[0]

const guardResponsesClient = (client: OpenAiClient.Service) =>
  OpenAiClient.OpenAiClient.of({
    ...client,
    createResponse: Effect.fn('OpenAiClient.OpenAiClient.createResponse')(function* (
      options: CreateResponseInput,
    ) {
      const pair = yield* client.createResponse(options)
      const error = pair[0].error
      if (error === undefined || error === null) return pair
      return yield* AiError.make({
        module: 'Models.Responses',
        method: 'createResponse',
        reason: new AiError.InvalidRequestError({
          description: `${error.code}: ${error.message}`,
        }),
      })
    }),
  })

const makeResponsesModel = Effect.fnUntraced(function* (
  config: LlmConfig,
  http: HttpClient.HttpClient,
) {
  if (config.api !== 'responses') return undefined
  const apiUrl = config.baseUrl.replace(/\/+$/, '')
  const client = yield* (
    config.apiKey === ''
      ? OpenAiClient.make({ apiUrl })
      : OpenAiClient.make({ apiUrl, apiKey: Redacted.make(config.apiKey) })
  ).pipe(Effect.provideService(HttpClient.HttpClient, http))
  return yield* OpenAiLanguageModel.make({ model: config.model }).pipe(
    Effect.provideService(OpenAiClient.OpenAiClient, guardResponsesClient(client)),
  )
})

export const llmClient = Effect.fn('Models.llmClient')(function* (config: LlmConfig) {
  const http = yield* HttpClient.HttpClient
  const usage = yield* UsageReporter
  const hold = yield* Ref.make(0)
  const responsesModel = yield* makeResponsesModel(config, http)
  const deps: ClientDeps = { config, http, usage, hold, responsesModel }
  return {
    complete: (request: CompletionRequest) => completeWith(deps, request),
    stream: (request: CompletionRequest) => streamWith(deps, request),
  }
})

export const llmLayer = (config: LlmConfig) => Layer.effect(Llm, llmClient(config))

const makeFallbackLlm = Effect.fn('Models.makeFallbackLlm')(function* (
  configs: ReadonlyArray<LlmConfig>,
) {
  if (configs.length === 0) {
    return yield* new ModelRequestError({
      operation: 'Models.makeFallbackLlm',
      message: 'at least one model configuration is required',
    })
  }
  const clients: Array<LlmClient> = []
  for (const config of configs) clients.push(yield* llmClient(config))
  const current = yield* Ref.make(0)

  const complete = Effect.fn('Models.Fallback.complete')(function* (request: CompletionRequest) {
    for (;;) {
      const index = yield* Ref.get(current)
      const client = clients[index]
      if (client === undefined) {
        return yield* new ModelQuotaExhaustedError({
          operation: 'Models.Fallback.complete',
          message: 'quota exhausted for every fallback model',
        })
      }
      const result = yield* client.complete(request).pipe(Effect.result)
      if (Result.isSuccess(result)) return result.success
      if (!isQuotaExhausted(result.failure)) return yield* result.failure
      yield* Ref.set(current, Math.min(index + 1, clients.length - 1))
      if (index + 1 >= clients.length) return yield* result.failure
    }
  })

  const streamOnce = (
    index: number,
    request: CompletionRequest,
    emitted: Ref.Ref<boolean>,
    // oxlint-disable-next-line anti-slop/no-return-type-annotations -- recursive stream fallback cannot infer its return type
  ): Stream.Stream<CompletionChunk, LlmError> => {
    const client = clients[index]
    if (client === undefined) {
      return Stream.fail(
        new ModelQuotaExhaustedError({
          operation: 'Models.Fallback.stream',
          message: 'quota exhausted for every fallback model',
        }),
      )
    }
    return client.stream(request).pipe(
      Stream.tap(() => Ref.set(emitted, true)),
      Stream.catch(error =>
        isQuotaExhausted(error)
          ? Stream.unwrap(
              Effect.gen(function* () {
                const hasEmitted = yield* Ref.get(emitted)
                if (hasEmitted) return Stream.fail(error)
                yield* Ref.set(current, Math.min(index + 1, clients.length - 1))
                return index + 1 >= clients.length
                  ? Stream.fail(error)
                  : streamOnce(index + 1, request, emitted)
              }),
            )
          : Stream.fail(error),
      ),
    )
  }

  const stream = (request: CompletionRequest) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const emitted = yield* Ref.make(false)
        const index = yield* Ref.get(current)
        return streamOnce(index, request, emitted)
      }),
    )

  return { complete: (request: CompletionRequest) => complete(request), stream }
})

export const fallbackLlmLayer = (configs: ReadonlyArray<LlmConfig>) =>
  Layer.effect(Llm, makeFallbackLlm(configs))
