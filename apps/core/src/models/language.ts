import { Effect, Duration, Schedule, Schema, Ref, Context, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { OpenAiClient, OpenAiLanguageModel } from '@effect/ai-openai'
import * as Compat from '@effect/ai-openai-compat'
import { LanguageModel, Tool, Toolkit, type Prompt, type AiError } from 'effect/ai'
import type { Slot, UsageKind } from '@blob-1/contracts'
import { credentials, providers, slots } from './models.ts'
import { changed, now, problem } from '../shared/services.ts'
export class Fallback extends Context.Service<Fallback, Ref.Ref<string | null>>()(
  '@blob-1/core/models/language/Fallback',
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
export interface Spec {
  name: string
  description: string
  input_schema: Schema.JsonObject
}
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
      : Compat.OpenAiLanguageModel.layer({ model, config: { reasoning_effort: effort } }).pipe(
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
  specs: readonly Spec[],
  choice: Slot,
  cacheKey?: string,
) {
  const sql = yield* SqlClient.SqlClient
  const { client, slot } = yield* selectModel(choice, cacheKey)
  const toolkit = Toolkit.make(
    ...specs.map(s =>
      Tool.dynamic(s.name, { description: s.description, parameters: s.input_schema }),
    ),
  )
  const output = yield* LanguageModel.generateText({
    prompt,
    toolkit,
    disableToolCallResolution: true,
  }).pipe(
    Effect.provide(client),
    Effect.retry({ times: 7, schedule: retry, while: e => e.reason._tag === 'RateLimitError' }),
  )
  const u = output.usage
  const usage = {
    inputTokens: u.inputTokens.total ?? 0,
    cachedTokens: u.inputTokens.cacheRead ?? 0,
    outputTokens: u.outputTokens.total ?? 0,
  }
  yield* sql`insert into usage_events(ts,kind,provider,model,input_tokens,cached_tokens,output_tokens) values(${yield* now},${kind},${slot.provider},${slot.model},${usage.inputTokens},${usage.cachedTokens},${usage.outputTokens})`
  yield* changed('usage')
  return { output, usage }
})

const role = { chat: 'main', task: 'main', utility: 'utility', compaction: 'compaction' } as const
export const generate = Effect.fn('Language.generate')(function* (
  kind: UsageKind,
  prompt: Prompt.Prompt,
  specs: readonly Spec[] = [],
  choice?: Slot,
  cacheKey?: string,
) {
  const s = yield* slots
  const selected = choice ?? s[role[kind]] ?? s.main
  if (!selected) return yield* problem('Configure a main model first')
  const main = s.main
  const call = (model: Slot) => request(kind, prompt, specs, model, cacheKey)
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
