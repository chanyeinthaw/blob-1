import { Context, Effect, type Schema } from 'effect'
import { Tool, type LanguageModel, type Prompt } from 'effect/ai'
import type { Slot, UsageKind } from '@blob-1/contracts'
import type { Problem } from '@blob-1/shared'
export interface Spec {
  name: string
  description: string
  input_schema: Schema.JsonObject
}

export const dynamicTool = (s: Spec) =>
  Tool.dynamic(s.name, { description: s.description, parameters: s.input_schema })
type Output = LanguageModel.GenerateTextResponse<Record<string, ReturnType<typeof dynamicTool>>>
export interface Generation {
  readonly output: Pick<Output, 'text' | 'content' | 'toolCalls'>
  readonly usage: { inputTokens: number; outputTokens: number; cachedTokens: number }
}
export class Language extends Context.Service<
  Language,
  (
    kind: UsageKind,
    prompt: Prompt.Prompt,
    specs?: readonly Spec[],
    choice?: Slot,
    cacheKey?: string,
  ) => Effect.Effect<Generation, Problem>
>()('@blob-1/llm/language') {}
export const generate = Effect.fn('Language.generate')(function* (
  ...args: Parameters<typeof Language.Service>
) {
  return yield* (yield* Language)(...args)
})
