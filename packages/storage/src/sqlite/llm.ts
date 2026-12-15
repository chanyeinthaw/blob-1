import { Context, Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
import type { ProviderApi, Reasoning, ModelInfo, ProviderItem } from '@blob-1/contracts'
export interface Provider {
  id: string
  api: ProviderApi
  baseUrl: string
  secret: string | null
}
const repository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return {
    transaction: sql.withTransaction,
    recordUsage: ({
      now,
      kind,
      provider,
      model,
      input,
      cached,
      output,
    }: {
      now: number
      kind: string
      provider: string
      model: string
      input: number
      cached: number
      output: number
    }) =>
      sql`insert into usage_events(ts,kind,provider,model,input_tokens,cached_tokens,output_tokens) values(${now},${kind},${provider},${model},${input},${cached},${output})`,
    providers: () =>
      sql<Provider>`select id,replace(api,'openai-','') api,base_url baseUrl,api_key secret from providers order by id`,
    removeStale: (provider: string, kept: string) =>
      sql`delete from models where provider=${provider} and id not in (select value from json_each(${kept}))`,
    putModel: (provider: string, model: string, context: number | null) =>
      sql`insert into models(provider,id,context_window) values(${provider},${model},${context}) on conflict(provider,id) do update set context_window=excluded.context_window`,
    removeProvider: (id: string) => sql`delete from providers where id=${id}`,
    slots: () =>
      sql<{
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
      }>`select * from bot_models where bot_id='default'`,
    catalog: () =>
      sql<
        Omit<ModelInfo, 'enabled' | 'images'> & {
          provider: string
          enabled: number
          images: number
        }
      >`select m.provider,m.id,m.context_window context,m.context_limit as "limit",e.model is not null enabled,i.model is not null images from models m left join model_enabled e on e.provider=m.provider and e.model=m.id left join model_images i on i.provider=m.provider and i.model=m.id order by m.id`,
    ensureSlots: () => sql`insert or ignore into bot_models(bot_id) values('default')`,
    listProviders: () =>
      sql<ProviderItem>`select p.id,replace(p.api,'openai-','') api,p.base_url baseUrl,case when p.api_key is null then 'missing' else 'set' end apiKey,count(m.id) modelCount from providers p left join models m on m.provider=p.id group by p.id order by p.id`,
    putProvider: ({
      id,
      api,
      url,
      secret,
    }: {
      id: string
      api: string
      url: string
      secret: string | null
    }) =>
      sql`insert into providers(id,api,base_url,api_key) values(${id},${api},${url},${secret}) on conflict(id) do update set api=excluded.api,base_url=excluded.base_url,api_key=coalesce(excluded.api_key,api_key)`,
    setApi: (api: string, id: string) => sql`update providers set api=${api} where id=${id}`,
    setKey: (key: string, id: string) => sql`update providers set api_key=${key} where id=${id}`,
    clearKey: (id: string) => sql`update providers set api_key=null where id=${id}`,
    setLimit: (limit: number | null, provider: string, model: string) =>
      sql`update models set context_limit=${limit} where provider=${provider} and id=${model}`,
    enable: (provider: string, model: string) =>
      sql`insert or ignore into model_enabled values(${provider},${model})`,
    disable: (provider: string, model: string) =>
      sql`delete from model_enabled where provider=${provider} and model=${model}`,
    enableImages: (provider: string, model: string) =>
      sql`insert or ignore into model_images values(${provider},${model})`,
    disableImages: (provider: string, model: string) =>
      sql`delete from model_images where provider=${provider} and model=${model}`,
    setSlot: ({
      name,
      provider,
      model,
      reasoning,
    }: {
      name: string
      provider: string | null
      model: string | null
      reasoning: string | null
    }) => {
      const level = name === 'default' ? 'reasoning' : name + '_reasoning'
      const extra =
        name === 'decision'
          ? sql``
          : sql`,${sql(level)}=${reasoning ?? (name === 'default' ? 'medium' : null)}`
      return sql`update bot_models set ${sql(name + '_provider')}=${provider ?? null},${sql(name + '_model')}=${model ?? null}${extra} where bot_id='default'`
    },
  }
})
export class ModelStore extends Context.Service<ModelStore, Effect.Success<typeof repository>>()(
  '@blob-1/storage/sqlite/llm/ModelStore',
) {}
export const ModelStoreLive = Layer.effect(ModelStore, repository)
