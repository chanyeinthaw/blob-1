import type { RequestPayload, Reasoning } from '@blob-1/contracts'
import { Effect, Redacted, Schema } from 'effect'
import { ModelStore, type Provider } from '@blob-1/storage/llm'
import { HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'
import { json } from '@blob-1/shared/encoding'
import { ok, problem } from '@blob-1/shared'
import { Vault } from '@blob-1/secrets/vault'

const dbApi = {
  responses: 'openai-responses',
  completions: 'openai-completions',
  'opencode-go': 'opencode-go',
  decision: 'decision',
}
export const providers = Effect.gen(function* () {
  const db = yield* ModelStore
  return yield* db.providers()
})
export const credentials = Effect.fn('credentials')(function* (p: Provider) {
  const vault = yield* Vault
  return {
    apiUrl: p.baseUrl.replace(/\/+$/, ''),
    apiKey: p.secret ? Redacted.make(yield* vault.open(p.secret)) : undefined,
  }
})
const discoverResponse = HttpClientResponse.schemaBodyJson(
  Schema.Struct({
    data: Schema.Array(
      Schema.Struct({ id: Schema.String, context_window: Schema.optional(Schema.Int) }),
    ),
  }),
)
const replaceModels = Effect.fn('replaceModels')(function* (
  provider: string,
  items: readonly { id: string; context_window?: number | undefined }[],
) {
  const db = yield* ModelStore
  yield* db.transaction(
    Effect.gen(function* () {
      const kept = yield* json(items.map(m => m.id))
      yield* db.removeStale(provider, kept)
      for (const m of items) yield* db.putModel(provider, m.id, m.context_window ?? null)
    }),
  )
})
const remove = Effect.fn('removeProvider')(function* (id: string) {
  const db = yield* ModelStore
  const selected = Object.values(yield* slots)
  if (selected.some(s => s?.provider === id))
    return yield* problem('Provider is used by a model slot')
  yield* db.removeProvider(id)
  return ok
})
const refresh = Effect.fn('refresh')(function* ({ id }: { id?: string | undefined }) {
  let count = 0
  for (const p of yield* providers) {
    if ((id && p.id !== id) || p.api === 'decision') continue
    const { apiKey, apiUrl } = yield* credentials(p)
    const req = HttpClientRequest.get(apiUrl + '/models')
    const res = yield* HttpClient.execute(
      apiKey ? HttpClientRequest.bearerToken(req, Redacted.value(apiKey)) : req,
    ).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(discoverResponse),
      Effect.timeout('30 seconds'),
    )
    yield* replaceModels(p.id, res.data)
    count += res.data.length
  }
  return { count }
})
const asSlot = (provider: string | null, model: string | null, reasoning: Reasoning) =>
  provider && model ? { provider, model, reasoning } : null
export const slots = Effect.gen(function* () {
  const db = yield* ModelStore
  const [row] = yield* db.slots()
  if (!row) return { main: null, compaction: null, utility: null, decision: null }
  return {
    main: asSlot(row.default_provider, row.default_model, row.reasoning),
    compaction: asSlot(
      row.compaction_provider,
      row.compaction_model,
      row.compaction_reasoning ?? row.reasoning,
    ),
    utility: asSlot(row.utility_provider, row.utility_model, row.utility_reasoning ?? 'low'),
    decision:
      row.decision_provider && row.decision_model
        ? { provider: row.decision_provider, model: row.decision_model }
        : null,
  }
})
export const models = Effect.gen(function* () {
  const db = yield* ModelStore
  const rows = yield* db.catalog()
  return {
    ...(yield* slots),
    providers: (yield* providers).map(({ id, api }) => ({
      id,
      api,
      models: rows
        .filter(m => m.provider === id)
        .map(m => ({
          id: m.id,
          context: m.context,
          limit: m.limit,
          enabled: !!m.enabled,
          images: !!m.images,
        })),
    })),
  }
})
const setSlot = (name: 'default' | 'utility' | 'compaction' | 'decision') =>
  Effect.fn('setSlot')(function* (input: {
    provider?: string | undefined
    model?: string | undefined
    reasoning?: Reasoning | undefined
  }) {
    const db = yield* ModelStore
    const { provider, model, reasoning } = input
    if (!!provider !== !!model) return yield* problem('Select a provider and model together')
    yield* db.ensureSlots()
    yield* db.setSlot({
      name,
      provider: provider ?? null,
      model: model ?? null,
      reasoning: reasoning ?? null,
    })
    return ok
  })
export const modelOperations = Effect.gen(function* () {
  const db = yield* ModelStore
  const vault = yield* Vault
  return {
    providersList: Effect.fn('Models.providersList')(function* () {
      const rows = yield* db.listProviders()
      return { providers: rows }
    }),
    providersAdd: (p: RequestPayload<'providers.add'>) =>
      db.transaction(
        Effect.gen(function* () {
          if (!p.id.trim() || !URL.canParse(p.baseUrl) || !/^https?:\/\//.test(p.baseUrl))
            return yield* problem('Invalid provider ID or URL')
          const secret = p.apiKey ? yield* vault.seal(p.apiKey) : null
          yield* db.putProvider({ id: p.id, api: dbApi[p.api], url: p.baseUrl, secret })
          if (p.models?.length)
            yield* replaceModels(
              p.id,
              p.models.map(id => ({ id })),
            )
          return ok
        }),
      ),
    providersSetApi: (p: RequestPayload<'providers.setApi'>) =>
      db.setApi(dbApi[p.api], p.id).pipe(Effect.as(ok)),
    providersSetKey: (p: RequestPayload<'providers.setKey'>) =>
      vault.seal(p.apiKey).pipe(
        Effect.flatMap(k => db.setKey(k, p.id)),
        Effect.as(ok),
      ),
    providersClearKey: (p: RequestPayload<'providers.clearKey'>) =>
      db.clearKey(p.id).pipe(Effect.as(ok)),
    providersRemove: (p: RequestPayload<'providers.remove'>) => remove(p.id),
    providersRefresh: refresh,
    modelsGet: () => models,
    modelsSetMain: setSlot('default'),
    modelsSetUtility: setSlot('utility'),
    modelsSetDecision: setSlot('decision'),
    modelsSetCompaction: setSlot('compaction'),
    modelsSetLimit: (p: RequestPayload<'models.setLimit'>) =>
      db.setLimit(p.limit, p.provider, p.model).pipe(Effect.as(ok)),
    modelsSetEnabled: (p: RequestPayload<'models.setEnabled'>) =>
      (p.enabled ? db.enable(p.provider, p.model) : db.disable(p.provider, p.model)).pipe(
        Effect.as(ok),
      ),
    modelsSetImages: (p: RequestPayload<'models.setImages'>) =>
      (p.images
        ? db.enableImages(p.provider, p.model)
        : db.disableImages(p.provider, p.model)
      ).pipe(Effect.as(ok)),
  }
})
