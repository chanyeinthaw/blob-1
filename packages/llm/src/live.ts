import { Language, type AnyTool } from './language.ts'
import { Effect, Duration, Result, Schedule, Ref, Context, Layer } from 'effect'
import { ModelStore } from '@blob-1/storage/llm'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { OpenAiClient, OpenAiLanguageModel } from '@effect/ai-openai'
import * as Compat from '@effect/ai-openai-compat'
import { LanguageModel, Prompt, Toolkit, type AiError } from 'effect/ai'
import type { Slot, UsageKind } from '@blob-1/contracts'
import { credentials, providers, slots } from './models.ts'
import { changed, now, problem } from '@blob-1/shared'
class Fallback extends Context.Service<Fallback, Ref.Ref<string | null>>()(
  '@blob-1/llm/live/Fallback',
) {
  static readonly layer = Layer.effect(Fallback, Ref.make<string | null>(null))
}
const retry = Schedule.exponential('1 second').pipe(
  Schedule.modifyDelay<Duration.Duration, AiError.AiError, never, never>(({ duration, input }) => {
    const delay = input.reason._tag === 'RateLimitError' ? input.reason.retryAfter : undefined
    return Effect.succeed(
      delay
        ? Duration.min(delay, Duration.seconds(300))
        : Duration.min(duration, Duration.seconds(60)),
    )
  }),
)
const selectModel = Effect.fn('selectModel')(function* (slot: Slot, cacheKey?: string) {
  const p = (yield* providers).find(item => item.id === slot.provider)
  if (!p || p.api === 'decision') return yield* problem('Invalid language model provider')
  const options = yield* credentials(p)
  const effort = slot.reasoning === 'off' ? 'none' : slot.reasoning
  const model = slot.model
  const client =
    p.api === 'responses'
      ? OpenAiLanguageModel.layer({
          model,
          config: {
            strictJsonSchema: false,
            store: false,
            prompt_cache_key: cacheKey,
            reasoning: { effort },
          },
        }).pipe(Layer.provide(OpenAiClient.layer(options)))
      : Compat.OpenAiLanguageModel.layer({
          model,
          config: { strictJsonSchema: false, reasoning_effort: effort },
        }).pipe(
          Layer.provide(
            Compat.OpenAiClient.layer(
              p.api === 'opencode-go' && cacheKey
                ? {
                    ...options,
                    transformClient: HttpClient.mapRequest(
                      HttpClientRequest.setHeader('x-opencode-session', cacheKey),
                    ),
                  }
                : options,
            ),
          ),
        )
  return { slot, client }
})
const request = Effect.fn('Language.request')(function* (
  kind: UsageKind,
  prompt: Prompt.Prompt,
  tools: readonly AnyTool[],
  choice: Slot,
  cacheKey?: string,
) {
  const db = yield* ModelStore
  const { client, slot } = yield* selectModel(choice, cacheKey)
  const toolkit = Toolkit.make(...tools)
  const callModel = (currentPrompt: Prompt.Prompt) =>
    LanguageModel.generateText({
      prompt: currentPrompt,
      toolkit,
      disableToolCallResolution: true,
      toolCallValidation: 'deferred',
    }).pipe(
      Effect.provide(client),
      Effect.retry({ times: 7, schedule: retry, while: e => e.reason._tag === 'RateLimitError' }),
    )
  const generateWithParseRetry = Effect.fn('Language.generateWithParseRetry')(function* (
    initialPrompt: Prompt.Prompt,
  ) {
    let currentPrompt = initialPrompt
    for (let attempt = 0; ; attempt++) {
      const res = yield* Effect.result(callModel(currentPrompt))
      if (Result.isSuccess(res)) return res.success
      if (res.failure.reason._tag !== 'ToolParameterValidationError' || attempt >= 2)
        return yield* res.failure
      const { toolName, description } = res.failure.reason
      currentPrompt = Prompt.concat(
        currentPrompt,
        Prompt.make([
          {
            role: 'user',
            content: `Your previous tool call for "${toolName}" had invalid JSON arguments: ${description}. Retry with valid JSON.`,
          },
        ]),
      )
    }
  })
  const output = yield* generateWithParseRetry(prompt)
  const u = output.usage
  const usage = {
    inputTokens: u.inputTokens.total ?? 0,
    cachedTokens: u.inputTokens.cacheRead ?? 0,
    outputTokens: u.outputTokens.total ?? 0,
  }
  yield* db.recordUsage({
    now: yield* now,
    kind,
    provider: slot.provider,
    model: slot.model,
    input: usage.inputTokens,
    cached: usage.cachedTokens,
    output: usage.outputTokens,
  })
  yield* changed('usage')
  return { output, usage }
})

const role = { chat: 'main', task: 'main', utility: 'utility', compaction: 'compaction' } as const
const generateText = Effect.fn('Language.generate')(function* (
  kind: UsageKind,
  prompt: Prompt.Prompt,
  tools: readonly AnyTool[] = [],
  choice?: Slot,
  cacheKey?: string,
) {
  const s = yield* slots
  const selected = choice ?? s[role[kind]] ?? s.main
  if (!selected) return yield* problem('Configure a main model first')
  const main = s.main
  const call = (model: Slot) => request(kind, prompt, tools, model, cacheKey)
  if (kind !== 'compaction' || !main || !s.compaction) return yield* call(selected)
  const fallback = yield* Fallback
  const key = [selected.provider, selected.model, main.provider, main.model].join('\0')
  if ((yield* Ref.get(fallback)) === key) return yield* call(main)
  return yield* call(selected).pipe(
    Effect.catchIf(
      e => e._tag === 'AiError' && e.reason._tag === 'QuotaExhaustedError',
      () => Ref.set(fallback, key).pipe(Effect.andThen(call(main))),
    ),
  )
})

export const LanguageLive = Layer.effect(
  Language,
  Effect.gen(function* () {
    const services = yield* Effect.context<Effect.Services<ReturnType<typeof generateText>>>()
    return (...args: Parameters<typeof generateText>) =>
      generateText(...args).pipe(
        Effect.provideContext(services),
        Effect.mapError(e => problem(e.message)),
      )
  }),
).pipe(Layer.provide(Fallback.layer))
