/* oxlint-disable eslint/complexity, typescript/consistent-type-assertions, anti-slop/require-safety-comment-for-type-assertion, unicorn/consistent-function-scoping -- Resolution logic is a direct port of the Rust model store behavior. */
import { Context, Effect, Layer, Ref, Schema } from 'effect'
import { HttpClient } from 'effect/http'
import { SqlClient } from 'effect/sql'

import {
  fallbackLlmLayer,
  Llm,
  llmLayer,
  UsageReporter,
  type LlmClient,
  type UsageKind,
} from '../models/index.ts'
import { Sealer } from '../store/Sealer.ts'
import type { StoreError } from '../store/errors.ts'
import type { UnsealError } from '../store/crypto.ts'
import { storeError } from '../store/errors.ts'

const ReasoningLevel = Schema.Literals(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
type ReasoningLevel = typeof ReasoningLevel.Type

interface ModelSelection {
  readonly images: boolean
  readonly provider: string
  readonly model: string
  readonly reasoning: ReasoningLevel
}

export interface ConnectedModel {
  readonly llm: LlmClient
  readonly contextWindow: number | undefined
  readonly selection: ModelSelection
}

interface CurrentModels {
  readonly main: ConnectedModel
  readonly summarizer: Readonly<{ llm: LlmClient; contextWindow: number | undefined }> | undefined
  readonly compactor: LlmClient
}

class ModelResolutionError extends Schema.TaggedError<
  ModelResolutionError,
  { readonly brand: unique symbol }
>()('ModelResolutionError', { message: Schema.String }) {}

export type ChatModelsError = ModelResolutionError | StoreError | UnsealError

export interface ChatModelsService {
  readonly list: (search?: string) => Effect.Effect<string, ChatModelsError>
  readonly connect: (
    choice?: Readonly<{ provider: string; model: string }>,
    reasoning?: ReasoningLevel,
  ) => Effect.Effect<ConnectedModel, ChatModelsError>
  readonly current: Effect.Effect<CurrentModels, ChatModelsError>
  readonly summarizerSnapshot: () =>
    | { llm: LlmClient; contextWindow: number | undefined }
    | undefined
}

export class ChatModels extends Context.Service<ChatModels, ChatModelsService>()(
  '@blob-1/core/loops/ChatModels',
) {
  static readonly layer = (agentId: string) => Layer.effect(ChatModels, makeChatModels(agentId))
}

interface ProviderRow {
  readonly id: string
  readonly api: string
  readonly base_url: string
  readonly api_key: string | null
}

interface ModelRow {
  readonly provider: string
  readonly id: string
  readonly context_window: number | null
  readonly context_limit: number | null
  readonly images: number
  readonly enabled: number
}

interface ReasoningRow {
  readonly provider: string
  readonly model: string
  readonly level: string
  readonly value: string | null
}

interface AgentModelsRow {
  readonly default_provider: string | null
  readonly default_model: string | null
  readonly reasoning: string
  readonly compaction_provider: string | null
  readonly compaction_model: string | null
  readonly compaction_reasoning: string | null
}

interface StoredProvider {
  readonly id: string
  readonly api: 'responses' | 'completions' | 'opencode-go' | 'decision'
  readonly baseUrl: string
  readonly apiKey: string | null
}

interface StoredModel {
  readonly provider: string
  readonly id: string
  readonly contextWindow: number | undefined
  readonly contextLimit: number | undefined
  readonly images: boolean
  readonly enabled: boolean
  readonly reasoningMap: ReadonlyMap<string, string | null>
}

interface AgentSettings {
  readonly main: { provider: string; model: string } | undefined
  readonly mainReasoning: ReasoningLevel
  readonly compaction: { provider: string; model: string } | undefined
  readonly compactionReasoning: ReasoningLevel | undefined
}

interface Snapshot {
  readonly providers: ReadonlyArray<StoredProvider>
  readonly models: ReadonlyArray<StoredModel>
  readonly settings: AgentSettings
  readonly fingerprint: number
}

interface Working {
  readonly provider: StoredProvider
  readonly model: StoredModel
  readonly connected: ConnectedModel
}

interface Cache {
  fingerprint: number | undefined
  main: Working | undefined
  mainError: string | undefined
  summarizer: { llm: LlmClient; contextWindow: number | undefined } | undefined
  compactor: LlmClient | undefined
}

const reasoningOrder: ReadonlyArray<ReasoningLevel> = [
  'off',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]

const asReasoning = (value: string) =>
  reasoningOrder.includes(value as ReasoningLevel) ? (value as ReasoningLevel) : 'medium'

const resolutionError = (message: string) => new ModelResolutionError({ message })

const apiName = (api: string) => {
  if (api === 'openai-responses') return 'responses' as const
  if (api === 'openai-completions') return 'completions' as const
  if (api === 'opencode-go') return 'opencode-go' as const
  return 'decision' as const
}

const effectiveContext = (model: StoredModel) =>
  [model.contextLimit, model.contextWindow]
    .filter((value): value is number => value !== undefined)
    .reduce((minimum, value) => Math.min(minimum, value), Number.POSITIVE_INFINITY)

const contextOf = (model: StoredModel) => {
  const context = effectiveContext(model)
  return Number.isFinite(context) ? context : undefined
}

const validHttpUrl = (value: string) => {
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.host !== ''
  } catch {
    return false
  }
}

const fnv1a32 = (text: string) => {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash
}

const snapshotFingerprint = (
  settings: AgentSettings,
  providers: ReadonlyArray<StoredProvider>,
  storedModels: ReadonlyArray<StoredModel>,
) => fnv1a32(JSON.stringify([settings, providers, storedModels]))

const loadSnapshot = Effect.fn('ChatModels.loadSnapshot')(
  function* (sql: SqlClient.SqlClient, agentId: string) {
    const settingsRows = yield* sql<AgentModelsRow>`
      SELECT default_provider, default_model, reasoning, compaction_provider, compaction_model, compaction_reasoning
      FROM agent_models
      WHERE agent_id = ${agentId}
    `
    const settingsRow = settingsRows[0]
    const providerRows = yield* sql<ProviderRow>`
      SELECT id, api, base_url, api_key
      FROM providers
      ORDER BY id
    `
    const providers = providerRows.map(row => ({
      id: row.id,
      api: apiName(row.api),
      baseUrl: row.base_url,
      apiKey: row.api_key,
    }))
    const models = yield* sql<ModelRow>`
      SELECT provider, id, context_window, context_limit,
        EXISTS(
          SELECT 1 FROM model_images
          WHERE model_images.provider = models.provider AND model_images.model = models.id
        ) AS images,
        EXISTS(
          SELECT 1 FROM model_enabled
          WHERE model_enabled.provider = models.provider AND model_enabled.model = models.id
        ) AS enabled
      FROM models
      ORDER BY provider, id
    `
    const reasoningRows = yield* sql<ReasoningRow>`
      SELECT provider, model, level, value
      FROM model_reasoning
      ORDER BY provider, model, level
    `
    const reasoning = new Map<string, Map<string, string | null>>()
    for (const row of reasoningRows) {
      const key = `${row.provider}\0${row.model}`
      const map = reasoning.get(key) ?? new Map<string, string | null>()
      map.set(row.level, row.value)
      reasoning.set(key, map)
    }
    const storedModels: Array<StoredModel> = models.map(row => ({
      provider: row.provider,
      id: row.id,
      contextWindow: row.context_window ?? undefined,
      contextLimit: row.context_limit ?? undefined,
      images: row.images === 1,
      enabled: row.enabled === 1,
      reasoningMap: reasoning.get(`${row.provider}\0${row.id}`) ?? new Map(),
    }))
    const settings: AgentSettings = {
      main:
        settingsRow?.default_provider !== null &&
        settingsRow?.default_provider !== undefined &&
        settingsRow.default_model !== null &&
        settingsRow.default_model !== undefined
          ? { provider: settingsRow.default_provider, model: settingsRow.default_model }
          : undefined,
      mainReasoning: asReasoning(settingsRow?.reasoning ?? 'medium'),
      compaction:
        settingsRow?.compaction_provider !== null &&
        settingsRow?.compaction_provider !== undefined &&
        settingsRow.compaction_model !== null &&
        settingsRow.compaction_model !== undefined
          ? { provider: settingsRow.compaction_provider, model: settingsRow.compaction_model }
          : undefined,
      compactionReasoning:
        settingsRow?.compaction_reasoning === null ||
        settingsRow?.compaction_reasoning === undefined
          ? undefined
          : asReasoning(settingsRow.compaction_reasoning),
    }
    const fingerprint = snapshotFingerprint(settings, providers, storedModels)
    return { providers, models: storedModels, settings, fingerprint }
  },
  Effect.mapError(storeError('ChatModels.loadSnapshot')),
)

const findModel = Effect.fn('ChatModels.findModel')(function* (
  snapshot: Snapshot,
  providerId: string,
  modelId: string,
) {
  const provider = snapshot.providers.find(candidate => candidate.id === providerId)
  if (provider === undefined) {
    return yield* resolutionError(`unknown provider: ${providerId}`)
  }
  if (!validHttpUrl(provider.baseUrl)) {
    return yield* resolutionError(
      `provider ${provider.id} has an invalid base URL: expected an absolute http(s) URL`,
    )
  }
  const model = snapshot.models.find(
    candidate => candidate.provider === providerId && candidate.id === modelId,
  )
  if (model === undefined) {
    return yield* resolutionError(
      `unknown model ${providerId}/${modelId}; run \`agent models refresh\` first`,
    )
  }
  return [provider, model] as const
})

const makeChatModels = Effect.fn('ChatModels.make')(function* (agentId: string) {
  const sql = yield* SqlClient.SqlClient
  const sealer = yield* Sealer
  const http = yield* HttpClient.HttpClient
  const usage = yield* UsageReporter
  let snapshotCache: Cache | undefined
  const cache = yield* Ref.make<Cache>({
    fingerprint: undefined,
    main: undefined,
    mainError: undefined,
    summarizer: undefined,
    compactor: undefined,
  })

  const clientFor = Effect.fn('ChatModels.clientFor')(function* (
    provider: StoredProvider,
    model: StoredModel,
    reasoning: ReasoningLevel,
    kind: UsageKind,
  ) {
    if (provider.api === 'decision') {
      return yield* resolutionError(`decision provider ${provider.id} cannot run chat or tasks`)
    }
    const apiKey =
      provider.apiKey === null
        ? ''
        : yield* sealer
            .unseal(provider.apiKey)
            .pipe(
              Effect.mapError(
                error =>
                  new ModelResolutionError({ message: error.message }) as ModelResolutionError,
              ),
            )
    const llmContext = yield* Effect.scoped(
      Layer.build(
        llmLayer({
          api: provider.api,
          provider: provider.id,
          baseUrl: provider.baseUrl,
          apiKey,
          model: model.id,
          reasoning,
          images: model.images,
          kind,
        }),
      ).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.provideService(UsageReporter, usage),
      ),
    )
    const llm = Context.get(llmContext, Llm)
    const connected: ConnectedModel = {
      llm,
      contextWindow: contextOf(model),
      selection: {
        images: model.images,
        provider: provider.id,
        model: model.id,
        reasoning,
      },
    }
    return { provider, model, connected } satisfies Working
  })

  const resolveMain = Effect.fn('ChatModels.resolveMain')(function* (snapshot: Snapshot) {
    const selected = snapshot.settings.main
    if (selected === undefined) {
      return yield* resolutionError('no default model; run `agent model set <provider>/<model>`')
    }
    const [provider, model] = yield* findModel(snapshot, selected.provider, selected.model)
    return yield* clientFor(provider, model, snapshot.settings.mainReasoning, 'chat')
  })

  const resolveSummarizer = Effect.fn('ChatModels.resolveSummarizer')(function* (
    snapshot: Snapshot,
    main: Working | undefined,
  ) {
    const selected = snapshot.settings.compaction
    if (selected === undefined) return undefined
    const [provider, model] = yield* findModel(snapshot, selected.provider, selected.model)
    const reasoning = snapshot.settings.compactionReasoning ?? snapshot.settings.mainReasoning
    const compaction = yield* clientFor(provider, model, reasoning, 'compaction')
    const mainWindow = main?.connected.contextWindow
    const compactionWindow = contextOf(model)
    const contextWindow =
      compactionWindow !== undefined && mainWindow !== undefined
        ? Math.min(compactionWindow, mainWindow)
        : (compactionWindow ?? mainWindow)
    if (main !== undefined && (main.provider.id !== provider.id || main.model.id !== model.id)) {
      const fallbackContext = yield* Effect.scoped(
        Layer.build(
          fallbackLlmLayer([
            {
              api: provider.api === 'decision' ? 'completions' : provider.api,
              provider: provider.id,
              baseUrl: provider.baseUrl,
              apiKey:
                provider.apiKey === null
                  ? ''
                  : yield* sealer
                      .unseal(provider.apiKey)
                      .pipe(
                        Effect.mapError(
                          error => new ModelResolutionError({ message: error.message }),
                        ),
                      ),
              model: model.id,
              reasoning,
              images: model.images,
              kind: 'compaction',
            },
            {
              api: main.provider.api === 'decision' ? 'completions' : main.provider.api,
              provider: main.provider.id,
              baseUrl: main.provider.baseUrl,
              apiKey:
                main.provider.apiKey === null
                  ? ''
                  : yield* sealer
                      .unseal(main.provider.apiKey)
                      .pipe(
                        Effect.mapError(
                          error => new ModelResolutionError({ message: error.message }),
                        ),
                      ),
              model: main.model.id,
              reasoning: main.connected.selection.reasoning,
              images: main.model.images,
              kind: 'compaction',
            },
          ]),
        ).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
          Effect.provideService(UsageReporter, usage),
        ),
      )
      const fallback = Context.get(fallbackContext, Llm)
      return { llm: fallback, contextWindow }
    }
    return { llm: compaction.connected.llm, contextWindow }
  })

  const resolveCurrent = Effect.fn('ChatModels.current')(function* () {
    const snapshot = yield* loadSnapshot(sql, agentId)
    const cached = yield* Ref.get(cache)
    if (cached.fingerprint !== snapshot.fingerprint) {
      const mainResult = yield* resolveMain(snapshot).pipe(Effect.result)
      let main = cached.main
      let mainError: string | undefined
      if (mainResult._tag === 'Success') {
        main = mainResult.success
      } else {
        mainError = mainResult.failure.message
        yield* Effect.logWarning(mainError)
      }
      let summarizer = cached.summarizer
      const summarizerResult = yield* resolveSummarizer(snapshot, main).pipe(Effect.result)
      if (summarizerResult._tag === 'Success') {
        summarizer = summarizerResult.success
      } else {
        yield* Effect.logWarning(summarizerResult.failure.message)
      }
      const compactor = summarizer?.llm ?? main?.connected.llm ?? cached.compactor
      snapshotCache = {
        fingerprint: snapshot.fingerprint,
        main,
        mainError,
        summarizer,
        compactor,
      }
      yield* Ref.set(cache, snapshotCache)
    }
    const current = yield* Ref.get(cache)
    if (current.main === undefined || current.compactor === undefined) {
      return yield* resolutionError(current.mainError ?? 'no main model')
    }
    return {
      main: current.main.connected,
      summarizer: current.summarizer,
      compactor: current.compactor,
    }
  })

  const connect = Effect.fn('ChatModels.connect')(function* (
    choice?: Readonly<{ provider: string; model: string }>,
    reasoning?: ReasoningLevel,
  ) {
    if (choice === undefined) {
      const current = yield* resolveCurrent()
      if (reasoning === undefined || reasoning === current.main.selection.reasoning) {
        return current.main
      }
      const snapshot = yield* loadSnapshot(sql, agentId)
      const [provider, model] = yield* findModel(
        snapshot,
        current.main.selection.provider,
        current.main.selection.model,
      )
      return (yield* clientFor(provider, model, reasoning, 'chat')).connected
    }
    const snapshot = yield* loadSnapshot(sql, agentId)
    const [provider, model] = yield* findModel(snapshot, choice.provider, choice.model)
    if (!model.enabled) {
      return yield* resolutionError(`${choice.provider}/${choice.model}`)
    }
    const level = reasoning ?? snapshot.settings.mainReasoning
    return (yield* clientFor(provider, model, level, 'chat')).connected
  })

  const list = Effect.fn('ChatModels.list')(function* (search?: string) {
    const snapshot = yield* loadSnapshot(sql, agentId)
    const selected = snapshot.settings.main
    if (selected === undefined) {
      return yield* resolutionError('no default model')
    }
    const enabledOf = (providerId: string, modelId: string) =>
      snapshot.models.some(
        model => model.provider === providerId && model.id === modelId && model.enabled,
      )
    const unavailable = (enabled: boolean) => (enabled ? '' : ' (disabled for explicit selection)')
    const lines = [
      `default: provider=${selected.provider} model=${selected.model} reasoning=${snapshot.settings.mainReasoning}${unavailable(enabledOf(selected.provider, selected.model))}`,
      snapshot.settings.compaction === undefined
        ? 'compaction: default'
        : `compaction: provider=${snapshot.settings.compaction.provider} model=${snapshot.settings.compaction.model}${unavailable(enabledOf(snapshot.settings.compaction.provider, snapshot.settings.compaction.model))}`,
      'provider  model  context  reasoning  input',
    ]
    const needle = (search ?? '').toLowerCase()
    for (const provider of snapshot.providers) {
      if (provider.api === 'decision') continue
      for (const model of snapshot.models.filter(candidate => candidate.provider === provider.id)) {
        if (!model.enabled) continue
        if (
          needle !== '' &&
          !provider.id.toLowerCase().includes(needle) &&
          !model.id.toLowerCase().includes(needle)
        ) {
          continue
        }
        const context =
          model.contextLimit !== undefined &&
          model.contextWindow !== undefined &&
          model.contextLimit < model.contextWindow
            ? `${model.contextLimit} (of ${model.contextWindow})`
            : model.contextLimit !== undefined
              ? String(model.contextLimit)
              : model.contextWindow !== undefined
                ? String(model.contextWindow)
                : '-'
        const mapped = [...model.reasoningMap.entries()]
          .map(([level, value]) => `${level}=${value ?? '-'}`)
          .join(' ')
        const levels =
          provider.api === 'opencode-go'
            ? mapped === ''
              ? '-'
              : `unknown (mapped: ${mapped})`
            : reasoningOrder.join(' ')
        lines.push(
          `${provider.id}  ${model.id}  ${context}  ${levels}  ${model.images ? 'image' : 'text'}`,
        )
      }
    }
    return lines.join('\n')
  })

  return ChatModels.of({
    list,
    connect,
    current: resolveCurrent(),
    summarizerSnapshot: () => snapshotCache?.summarizer,
  })
})
