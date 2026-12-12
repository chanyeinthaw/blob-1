import { Effect, Redacted, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'
import type { ProviderApi, Reasoning, ModelInfo, ProviderItem } from '@blob-1/contracts'
import { json } from '../shared/encoding.ts'
import { ok, rpc } from '../web/rpc.ts'
import { problem } from '../shared/services.ts'
import { Vault } from '../security/vault.ts'

const dbApi = {
  responses: 'openai-responses',
  completions: 'openai-completions',
  'opencode-go': 'opencode-go',
  decision: 'decision',
}
interface Provider {
  id: string
  api: ProviderApi
  baseUrl: string
  secret: string | null
}
export const providers = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return yield* sql<Provider>`select id,replace(api,'openai-','') api,base_url baseUrl,api_key secret from providers order by id`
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
  const sql = yield* SqlClient.SqlClient
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const kept = yield* json(items.map(m => m.id))
      yield* sql`delete from models where provider=${provider} and id not in (select value from json_each(${kept}))`
      for (const m of items)
        yield* sql`insert into models(provider,id,context_window) values(${provider},${m.id},${m.context_window ?? null}) on conflict(provider,id) do update set context_window=excluded.context_window`
    }),
  )
})
const remove = Effect.fn('removeProvider')(function* (id: string) {
  const sql = yield* SqlClient.SqlClient
  const selected = Object.values(yield* slots)
  if (selected.some(s => s?.provider === id))
    return yield* problem('Provider is used by a model slot')
  yield* sql`delete from providers where id=${id}`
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
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* sql<{
    default_provider: string | null
    default_model: string | null
    reasoning: Reasoning
    compaction_provider: string | null
    compaction_model: string | null
    compaction_reasoning: Reasoning | null
    utility_provider: string | null
    utility_model: string | null
    utility_reasoning: Reasoning | null
    decision_provider: string | null
    decision_model: string | null
  }>`select * from bot_models where bot_id='default'`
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
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<
    Omit<ModelInfo, 'enabled' | 'images'> & { provider: string; enabled: number; images: number }
  >`select m.provider,m.id,m.context_window context,m.context_limit as "limit",e.model is not null enabled,i.model is not null images from models m left join model_enabled e on e.provider=m.provider and e.model=m.id left join model_images i on i.provider=m.provider and i.model=m.id order by m.id`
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
    const sql = yield* SqlClient.SqlClient
    const { provider, model, reasoning } = input
    if (!!provider !== !!model) return yield* problem('Select a provider and model together')
    yield* sql`insert or ignore into bot_models(bot_id) values('default')`
    const level = name === 'default' ? 'reasoning' : name + '_reasoning'
    const extra =
      name === 'decision'
        ? sql``
        : sql`,${sql(level)}=${reasoning ?? (name === 'default' ? 'medium' : null)}`
    yield* sql`update bot_models set ${sql(name + '_provider')}=${provider ?? null},${sql(name + '_model')}=${model ?? null}${extra} where bot_id='default'`
    return ok
  })
export const modelRoutes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const vault = yield* Vault
  return [
    rpc('providers.list', () =>
      Effect.gen(function* () {
        const rows =
          yield* sql<ProviderItem>`select p.id,replace(p.api,'openai-','') api,p.base_url baseUrl,case when p.api_key is null then 'missing' else 'set' end apiKey,count(m.id) modelCount from providers p left join models m on m.provider=p.id group by p.id order by p.id`
        return { providers: rows }
      }),
    ),
    rpc('providers.add', p =>
      sql.withTransaction(
        Effect.gen(function* () {
          if (!p.id.trim() || !URL.canParse(p.baseUrl) || !/^https?:\/\//.test(p.baseUrl))
            return yield* problem('Invalid provider ID or URL')
          const secret = p.apiKey ? yield* vault.seal(p.apiKey) : null
          yield* sql`insert into providers(id,api,base_url,api_key) values(${p.id},${dbApi[p.api]},${p.baseUrl},${secret}) on conflict(id) do update set api=excluded.api,base_url=excluded.base_url,api_key=coalesce(excluded.api_key,api_key)`
          if (p.models?.length)
            yield* replaceModels(
              p.id,
              p.models.map(id => ({ id })),
            )
          return ok
        }),
      ),
    ),
    rpc('providers.setApi', p =>
      sql`update providers set api=${dbApi[p.api]} where id=${p.id}`.pipe(Effect.as(ok)),
    ),
    rpc('providers.setKey', p =>
      vault.seal(p.apiKey).pipe(
        Effect.flatMap(k => sql`update providers set api_key=${k} where id=${p.id}`),
        Effect.as(ok),
      ),
    ),
    rpc('providers.clearKey', p =>
      sql`update providers set api_key=null where id=${p.id}`.pipe(Effect.as(ok)),
    ),
    rpc('providers.remove', p => remove(p.id)),
    rpc('providers.refresh', refresh),
    rpc('models.get', () => models),
    rpc('models.setMain', setSlot('default')),
    rpc('models.setUtility', setSlot('utility')),
    rpc('models.setDecision', setSlot('decision')),
    rpc('models.setCompaction', setSlot('compaction')),
    rpc('models.setLimit', p =>
      sql`update models set context_limit=${p.limit} where provider=${p.provider} and id=${p.model}`.pipe(
        Effect.as(ok),
      ),
    ),
    rpc('models.setEnabled', p =>
      (p.enabled
        ? sql`insert or ignore into model_enabled values(${p.provider},${p.model})`
        : sql`delete from model_enabled where provider=${p.provider} and model=${p.model}`
      ).pipe(Effect.as(ok)),
    ),
    rpc('models.setImages', p =>
      (p.images
        ? sql`insert or ignore into model_images values(${p.provider},${p.model})`
        : sql`delete from model_images where provider=${p.provider} and model=${p.model}`
      ).pipe(Effect.as(ok)),
    ),
  ] as const
})
