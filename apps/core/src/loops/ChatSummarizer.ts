/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof -- The adapter classifies the model client's tagged error at the service boundary. */
import { Effect, Layer } from 'effect'

import { SummarizeError, Summarizer } from '../memory/index.ts'
import { ChatModels } from './ChatModels.ts'

const summarizeError = (error: unknown) => {
  const tag =
    typeof error === 'object' && error !== null && '_tag' in error ? error._tag : undefined
  const kind =
    tag === 'ModelContextOverflowError'
      ? 'context-overflow'
      : tag === 'ModelRefusedError'
        ? 'refused'
        : 'other'
  return new SummarizeError({
    kind,
    message: error instanceof Error ? error.message : String(error),
  })
}

export const chatSummarizerLayer = Layer.effect(
  Summarizer,
  Effect.gen(function* () {
    const models = yield* ChatModels
    const summarize = Effect.fn('Summarizer.summarize')(function* ({
      system,
      prompt,
    }: {
      readonly system: string
      readonly prompt: string
    }) {
      const current = yield* models.current
      const response = yield* current.compactor.complete({
        system,
        messages: [{ type: 'user', text: prompt }],
        tools: [],
        kind: 'compaction',
      })
      return response.text
    }, Effect.mapError(summarizeError))
    return Summarizer.of({ summarize })
  }),
)
