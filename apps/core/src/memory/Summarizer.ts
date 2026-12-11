import { Context, Effect, Schema } from 'effect'

export class SummarizeError extends Schema.TaggedError<
  SummarizeError,
  { readonly brand: unique symbol }
>()('SummarizeError', {
  kind: Schema.Literals(['context-overflow', 'refused', 'other']),
  message: Schema.String,
}) {}

interface SummarizeRequest {
  readonly system: string
  readonly prompt: string
}

export interface SummarizerService {
  readonly summarize: (request: SummarizeRequest) => Effect.Effect<string, SummarizeError>
}

export class Summarizer extends Context.Service<Summarizer, SummarizerService>()(
  '@blob-1/core/memory/Summarizer',
) {}
