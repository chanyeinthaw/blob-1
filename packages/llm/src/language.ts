import { Context, Effect, Schema } from 'effect'
import type { LanguageModel, Prompt, Tool } from 'effect/ai'
import type { Slot, UsageKind } from '@blob-1/contracts'
import type { Problem } from '@blob-1/shared'

export type AnyTool = Tool.Tool<
  string,
  {
    readonly parameters: Schema.Codec<unknown, unknown, never, never>
    readonly success: Schema.Codec<unknown, unknown, never, never>
    readonly failure: Schema.Codec<unknown, unknown, never, never>
    readonly failureMode: Tool.FailureMode
  },
  never
>

type Output = LanguageModel.GenerateTextResponse<Record<string, AnyTool>, 'deferred'>
export interface Generation {
  readonly output: Pick<Output, 'text' | 'content' | 'toolCalls'>
  readonly usage: { inputTokens: number; outputTokens: number; cachedTokens: number }
}
export class Language extends Context.Service<
  Language,
  (
    kind: UsageKind,
    prompt: Prompt.Prompt,
    tools?: readonly AnyTool[],
    choice?: Slot,
    cacheKey?: string,
  ) => Effect.Effect<Generation, Problem>
>()('@blob-1/llm/language') {}
export const generate = Effect.fn('Language.generate')(function* (
  ...args: Parameters<typeof Language.Service>
) {
  return yield* (yield* Language)(...args)
})
