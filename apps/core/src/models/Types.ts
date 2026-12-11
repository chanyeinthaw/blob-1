import { Context, Effect, Schema, Stream } from 'effect'

export const UsageKind = Schema.Literals(['chat', 'task', 'utility', 'compaction'])
export type UsageKind = typeof UsageKind.Type

export const Usage = Schema.Struct({
  input: Schema.Int,
  output: Schema.Int,
  cacheRead: Schema.Int,
  cacheWrite: Schema.Int,
  total: Schema.Int,
})
export type Usage = typeof Usage.Type

export const zeroUsage: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  total: 0,
}

export interface Image {
  readonly mime: string
  readonly data: Uint8Array
}

export type Message =
  | Readonly<{
      type: 'summary'
      text: string
      firstKept: number
      readFiles: ReadonlyArray<string>
      modifiedFiles: ReadonlyArray<string>
    }>
  | Readonly<{ type: 'user'; text: string }>
  | Readonly<{ type: 'assistant'; text: string }>
  | Readonly<{ type: 'tool-call'; id: string; name: string; arguments: string }>
  | Readonly<{
      type: 'tool-result'
      id: string
      name: string
      content: string
      images: ReadonlyArray<Image>
    }>

export interface ToolSpec {
  readonly name: string
  readonly description: string
  readonly inputSchema: string
}

export interface CompletionRequest {
  readonly system: string
  readonly messages: ReadonlyArray<Message>
  readonly tools: ReadonlyArray<ToolSpec>
  readonly cacheKey?: string
  readonly kind?: UsageKind
}

export interface ToolCallRequest {
  readonly id: string
  readonly name: string
  readonly arguments: string
}

export interface CompletionResponse {
  readonly text: string
  readonly toolCalls: ReadonlyArray<ToolCallRequest>
  readonly usage: Usage | undefined
}

export type CompletionChunk =
  | Readonly<{ type: 'text-delta'; text: string }>
  | Readonly<{
      type: 'tool-call-delta'
      index: number
      id?: string
      name?: string
      argumentsDelta: string
    }>
  | Readonly<{ type: 'done'; response: CompletionResponse }>

export class ModelRequestError extends Schema.TaggedError<
  ModelRequestError,
  { readonly brand: unique symbol }
>()('ModelRequestError', {
  operation: Schema.String,
  message: Schema.String,
}) {}

export class ModelContextOverflowError extends Schema.TaggedError<
  ModelContextOverflowError,
  { readonly brand: unique symbol }
>()('ModelContextOverflowError', {
  operation: Schema.String,
  message: Schema.String,
}) {}

export class ModelRefusedError extends Schema.TaggedError<
  ModelRefusedError,
  { readonly brand: unique symbol }
>()('ModelRefusedError', {
  operation: Schema.String,
  message: Schema.String,
}) {}

export class ModelRateLimitedError extends Schema.TaggedError<
  ModelRateLimitedError,
  { readonly brand: unique symbol }
>()('ModelRateLimitedError', {
  operation: Schema.String,
  message: Schema.String,
  retryAfterMs: Schema.NullOr(Schema.Finite),
}) {}

export class ModelQuotaExhaustedError extends Schema.TaggedError<
  ModelQuotaExhaustedError,
  { readonly brand: unique symbol }
>()('ModelQuotaExhaustedError', {
  operation: Schema.String,
  message: Schema.String,
}) {}

export class ModelAuthError extends Schema.TaggedError<
  ModelAuthError,
  { readonly brand: unique symbol }
>()('ModelAuthError', {
  operation: Schema.String,
  message: Schema.String,
}) {}

export class ModelTransportError extends Schema.TaggedError<
  ModelTransportError,
  { readonly brand: unique symbol }
>()('ModelTransportError', {
  operation: Schema.String,
  message: Schema.String,
}) {}

export type LlmError =
  | ModelRequestError
  | ModelContextOverflowError
  | ModelRefusedError
  | ModelRateLimitedError
  | ModelQuotaExhaustedError
  | ModelAuthError
  | ModelTransportError

export const isQuotaExhausted = (error: LlmError): error is ModelQuotaExhaustedError =>
  error._tag === 'ModelQuotaExhaustedError'

export interface LlmClient {
  readonly complete: (request: CompletionRequest) => Effect.Effect<CompletionResponse, LlmError>
  readonly stream: (request: CompletionRequest) => Stream.Stream<CompletionChunk, LlmError>
}

export class Llm extends Context.Service<Llm, LlmClient>()('@blob-1/core/models/Types/Llm') {}

export interface UsageReport {
  readonly kind: UsageKind
  readonly provider: string
  readonly model: string
  readonly usage: Usage
}

export interface UsageReporterService {
  readonly report: (report: UsageReport) => Effect.Effect<void>
}

export class UsageReporter extends Context.Service<UsageReporter, UsageReporterService>()(
  '@blob-1/core/models/Types/UsageReporter',
) {}
