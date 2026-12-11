import type { RequestPayload } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { HttpClientRequest } from 'effect/http'

import { cloudflareDecisionModels, isCloudflareAiUrl } from '../../models/index.ts'
import { agentModelsReply, catalogReply, providersReply, requireAgent, sqlite } from './data.ts'
import { providerApiIn, type DbProviderApi } from './data.ts'
import type { HandlerDeps } from './typesInternal.ts'

const validHttpUrl = (value: string) => {
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.host !== ''
  } catch {
    return false
  }
}

const optionalKey = (value: string | null) => {
  const trimmed = value?.trim() ?? ''
  return trimmed === '' ? null : trimmed
}

interface ModelProviderRow {
  readonly api: DbProviderApi
}

const modelProvider = (deps: HandlerDeps, provider: string, model: string) =>
  sqlite(deps.sql<ModelProviderRow>`
    SELECT providers.api FROM models
    JOIN providers ON providers.id = models.provider
    WHERE models.provider = ${provider} AND models.id = ${model}
  `)

const validateLlmSlot = Effect.fn('WebApi.validateLlmSlot')(function* (
  deps: HandlerDeps,
  slot: RequestPayload<'agents.models.setMain'>['slot'],
) {
  if (slot === null) return null
  const row = (yield* modelProvider(deps, slot.provider, slot.model))[0]
  if (row === undefined) return yield* Effect.fail('Unknown model')
  if (row.api === 'decision') {
    return yield* Effect.fail('Decision models can only be used in the Decision slot')
  }
  return slot
})

const validateDecisionSlot = Effect.fn('WebApi.validateDecisionSlot')(function* (
  deps: HandlerDeps,
  slot: RequestPayload<'agents.models.setDecision'>['slot'],
) {
  if (slot === null) return null
  const row = (yield* modelProvider(deps, slot.provider, slot.model))[0]
  if (row === undefined) return yield* Effect.fail('Unknown model')
  if (row.api !== 'decision') {
    return yield* Effect.fail('only decision providers can be used in the Decision slot')
  }
  return slot
})

interface RoleUseRow {
  readonly agent_id: string
}

const providerInUse = (deps: HandlerDeps, provider: string) =>
  sqlite(deps.sql<RoleUseRow>`
    SELECT agent_id FROM agent_models
    WHERE default_provider = ${provider} OR compaction_provider = ${provider}
      OR utility_provider = ${provider} OR decision_provider = ${provider}
    ORDER BY agent_id LIMIT 1
  `)

interface ProviderRow {
  readonly id: string
  readonly api: DbProviderApi
  readonly base_url: string
  readonly api_key: string | null
}

const providerRow = Effect.fn('WebApi.providerRow')(function* (deps: HandlerDeps, id: string) {
  const rows = yield* sqlite(deps.sql<ProviderRow>`
    SELECT id, api, base_url, api_key FROM providers
    WHERE id = ${id}
  `)
  const row = rows[0]
  if (row === undefined) return yield* Effect.fail(`Unknown provider ${id}`)
  return row
})

const ListedModel = Schema.Struct({
  id: Schema.String,
  context_length: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  context_window: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
})
const ModelsResponse = Schema.Struct({ data: Schema.Array(ListedModel) })
const decodeModelsResponse = Schema.decodeUnknownEffect(ModelsResponse)

const modelListUrl = (baseUrl: string) => `${baseUrl.replace(/\/+$/, '')}/models`

const discoverModels = Effect.fn('WebApi.discoverModels')(function* (
  deps: HandlerDeps,
  provider: ProviderRow,
) {
  if (provider.api === 'decision') {
    if (isCloudflareAiUrl(provider.base_url)) return cloudflareDecisionModels()
    return [] as ReadonlyArray<{ readonly id: string; readonly contextWindow: number | null }>
  }
  const key =
    provider.api_key === null
      ? ''
      : yield* deps.sealer.unseal(provider.api_key).pipe(Effect.mapError(error => error.message))
  let request = HttpClientRequest.get(modelListUrl(provider.base_url))
  if (key !== '') request = request.pipe(HttpClientRequest.bearerToken(key))
  const response = yield* deps.http
    .execute(request)
    .pipe(Effect.mapError(() => 'failed to reach provider'))
  if (response.status < 200 || response.status >= 300) {
    return yield* Effect.fail(`provider returned HTTP ${response.status}`)
  }
  const json = yield* response.json.pipe(Effect.mapError(() => 'provider returned invalid JSON'))
  const decoded = yield* decodeModelsResponse(json).pipe(
    Effect.mapError(() => 'provider returned an invalid model list'),
  )
  return decoded.data
    .map(model => ({
      id: model.id,
      contextWindow: model.context_length ?? model.context_window ?? null,
    }))
    .filter(model => provider.api !== 'opencode-go' || !model.id.includes('embedding'))
    .toSorted((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
})

const replaceModels = Effect.fn('WebApi.replaceModels')(function* (
  deps: HandlerDeps,
  provider: string,
  models: ReadonlyArray<{ readonly id: string; readonly contextWindow: number | null }>,
) {
  yield* sqlite(
    deps.sql.withTransaction(
      Effect.gen(function* () {
        const existing = yield* deps.sql<{ readonly id: string }>`
          SELECT id FROM models WHERE provider = ${provider}
        `
        const keep = new Set(models.map(model => model.id))
        for (const row of existing) {
          if (keep.has(row.id)) continue
          yield* deps.sql`
            DELETE FROM models WHERE provider = ${provider} AND id = ${row.id}
          `
        }
        for (const model of models) {
          yield* deps.sql`
            INSERT INTO models (provider, id, context_window)
            VALUES (${provider}, ${model.id}, ${model.contextWindow})
            ON CONFLICT (provider, id) DO UPDATE SET context_window = excluded.context_window
          `
        }
      }),
    ),
  )
})

const seedModels = Effect.fn('WebApi.seedModels')(function* (
  deps: HandlerDeps,
  provider: string,
  models: ReadonlyArray<{ readonly id: string; readonly contextWindow: number | null }>,
) {
  yield* replaceModels(deps, provider, models)
})

export const listProviders = (deps: HandlerDeps) => () => providersReply(deps.sql)
export const modelCatalog = (deps: HandlerDeps) => () => catalogReply(deps.sql)

export const addProvider = (deps: HandlerDeps) =>
  Effect.fn('WebApi.addProvider')(function* (payload: RequestPayload<'providers.add'>) {
    const id = payload.id.trim()
    let baseUrl = payload.baseUrl.trim()
    if (baseUrl === '' && payload.api === 'opencode-go') {
      baseUrl = 'https://opencode.ai/inference/go'
    }
    const explicit = (payload.models ?? []).map(model => model.trim()).filter(model => model !== '')
    if (id === '' || baseUrl === '') return yield* Effect.fail('ID and base URL are required')
    if (id.includes('/')) return yield* Effect.fail("Provider ID cannot contain '/'")
    const existing = yield* sqlite(
      deps.sql<{ readonly x: number }>`SELECT 1 AS x FROM providers WHERE id = ${id}`,
    )
    if (existing.length !== 0) return yield* Effect.fail(`Provider ${id} already exists`)
    if (!validHttpUrl(baseUrl)) return yield* Effect.fail('Base URL must be a valid http(s) URL')
    if (payload.api === 'decision' && !isCloudflareAiUrl(baseUrl) && explicit.length === 0) {
      return yield* Effect.fail('Enter at least one model ID for non-Cloudflare decision endpoints')
    }
    const key = optionalKey(payload.apiKey)
    const sealed =
      key === null
        ? null
        : yield* deps.sealer.seal(key).pipe(Effect.mapError(error => error.message))
    yield* sqlite(deps.sql`
      INSERT INTO providers (id, api, base_url, api_key)
      VALUES (${id}, ${providerApiIn[payload.api]}, ${baseUrl}, ${sealed})
    `)
    const seeded =
      explicit.length > 0
        ? explicit.map(model => ({ id: model, contextWindow: null }))
        : payload.api === 'decision' && isCloudflareAiUrl(baseUrl)
          ? cloudflareDecisionModels()
          : []
    yield* seedModels(deps, id, seeded)
    return yield* providersReply(deps.sql)
  })

export const updateProvider = (deps: HandlerDeps) =>
  Effect.fn('WebApi.updateProvider')(function* (payload: RequestPayload<'providers.update'>) {
    const provider = yield* providerRow(deps, payload.id)
    const baseUrl = payload.baseUrl?.trim()
    if (baseUrl !== undefined) {
      if (baseUrl === '' || !validHttpUrl(baseUrl)) {
        return yield* Effect.fail('Base URL must be a valid http(s) URL')
      }
    }
    const api = payload.api === undefined ? undefined : providerApiIn[payload.api]
    if (api === 'decision' && provider.api !== 'decision') {
      const targetUrl = baseUrl ?? provider.base_url
      const models = yield* sqlite(deps.sql<{ readonly x: number }>`
        SELECT 1 AS x FROM models WHERE provider = ${payload.id} LIMIT 1
      `)
      if (!isCloudflareAiUrl(targetUrl) && models.length === 0) {
        return yield* Effect.fail(
          'Enter at least one model ID for non-Cloudflare decision endpoints',
        )
      }
    }
    yield* sqlite(deps.sql`
      UPDATE providers
      SET base_url = ${baseUrl ?? provider.base_url}, api = ${api ?? provider.api}
      WHERE id = ${payload.id}
    `)
    return yield* providersReply(deps.sql)
  })

export const setProviderKey = (deps: HandlerDeps) =>
  Effect.fn('WebApi.setProviderKey')(function* (payload: RequestPayload<'providers.setKey'>) {
    const key = optionalKey(payload.apiKey)
    const sealed =
      key === null
        ? null
        : yield* deps.sealer.seal(key).pipe(Effect.mapError(error => error.message))
    const updated = yield* sqlite(deps.sql<{ readonly id: string }>`
      UPDATE providers SET api_key = ${sealed}
      WHERE id = ${payload.id}
      RETURNING id
    `)
    if (updated.length === 0) return yield* Effect.fail(`unknown provider: ${payload.id}`)
    return yield* providersReply(deps.sql)
  })

export const removeProvider = (deps: HandlerDeps) =>
  Effect.fn('WebApi.removeProvider')(function* (payload: RequestPayload<'providers.remove'>) {
    yield* providerRow(deps, payload.id)
    const uses = (yield* providerInUse(deps, payload.id))[0]
    if (uses !== undefined) {
      return yield* Effect.fail(
        `Provider ${payload.id} is used by a model slot on agent '${uses.agent_id}'`,
      )
    }
    yield* sqlite(deps.sql`DELETE FROM providers WHERE id = ${payload.id}`)
    return yield* providersReply(deps.sql)
  })

export const refreshProvider = (deps: HandlerDeps) =>
  Effect.fn('WebApi.refreshProvider')(function* (payload: RequestPayload<'providers.refresh'>) {
    const provider = yield* providerRow(deps, payload.id)
    let discovered = yield* discoverModels(deps, provider)
    if (provider.api === 'decision' && isCloudflareAiUrl(provider.base_url)) {
      const existing = yield* sqlite(deps.sql<{
        readonly id: string
        readonly context_window: number | null
      }>`
        SELECT id, context_window FROM models WHERE provider = ${payload.id}
      `)
      const merged = [...discovered]
      for (const model of existing) {
        if (!merged.some(candidate => candidate.id === model.id)) {
          merged.push({ id: model.id, contextWindow: model.context_window })
        }
      }
      discovered = merged
    }
    yield* replaceModels(deps, payload.id, discovered)
    return yield* providersReply(deps.sql)
  })

const requireModel = Effect.fn('WebApi.requireModel')(function* (
  deps: HandlerDeps,
  provider: string,
  model: string,
) {
  const rows = yield* sqlite(deps.sql<{ readonly x: number }>`
    SELECT 1 AS x FROM models WHERE provider = ${provider} AND id = ${model}
  `)
  if (rows.length === 0) return yield* Effect.fail('Unknown model')
})

export const setModelEnabled = (deps: HandlerDeps) =>
  Effect.fn('WebApi.setModelEnabled')(function* (payload: RequestPayload<'models.setEnabled'>) {
    yield* requireModel(deps, payload.provider, payload.model)
    yield* sqlite(
      payload.enabled
        ? deps.sql`
          INSERT OR IGNORE INTO model_enabled (provider, model)
          VALUES (${payload.provider}, ${payload.model})
        `
        : deps.sql`
          DELETE FROM model_enabled
          WHERE provider = ${payload.provider} AND model = ${payload.model}
        `,
    )
    return yield* catalogReply(deps.sql)
  })

export const setModelContextLimit = (deps: HandlerDeps) =>
  Effect.fn('WebApi.setModelContextLimit')(function* (
    payload: RequestPayload<'models.setContextLimit'>,
  ) {
    if (
      payload.limit !== null &&
      (!Number.isSafeInteger(payload.limit) || payload.limit <= 0 || payload.limit > 4_294_967_295)
    ) {
      return yield* Effect.fail('Context limit must be a positive integer')
    }
    const updated = yield* sqlite(deps.sql<{ readonly provider: string }>`
      UPDATE models SET context_limit = ${payload.limit}
      WHERE provider = ${payload.provider} AND id = ${payload.model}
      RETURNING provider
    `)
    if (updated.length === 0) return yield* Effect.fail('Unknown model')
    return yield* catalogReply(deps.sql)
  })

export const setModelImages = (deps: HandlerDeps) =>
  Effect.fn('WebApi.setModelImages')(function* (payload: RequestPayload<'models.setImages'>) {
    yield* requireModel(deps, payload.provider, payload.model)
    yield* sqlite(
      payload.images
        ? deps.sql`
          INSERT OR IGNORE INTO model_images (provider, model)
          VALUES (${payload.provider}, ${payload.model})
        `
        : deps.sql`
          DELETE FROM model_images
          WHERE provider = ${payload.provider} AND model = ${payload.model}
        `,
    )
    return yield* catalogReply(deps.sql)
  })

export const getAgentModels = (deps: HandlerDeps) =>
  Effect.fn('WebApi.getAgentModels')(function* (payload: RequestPayload<'agents.models.get'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    return yield* agentModelsReply(deps.sql, payload.agentId)
  })

const setSlot = (
  deps: HandlerDeps,
  agentId: string,
  slot: { readonly provider: string; readonly model: string; readonly reasoning: string } | null,
  columns: readonly [string, string, string],
) => {
  const [providerColumn, modelColumn, reasoningColumn] = columns
  return sqlite(
    deps.sql.unsafe(
      `INSERT INTO agent_models (agent_id, ${providerColumn}, ${modelColumn}, ${reasoningColumn})
     VALUES (?, ?, ?, ?)
     ON CONFLICT (agent_id) DO UPDATE SET
       ${providerColumn} = excluded.${providerColumn},
       ${modelColumn} = excluded.${modelColumn},
       ${reasoningColumn} = excluded.${reasoningColumn}`,
      [agentId, slot?.provider ?? null, slot?.model ?? null, slot?.reasoning ?? null],
    ),
  )
}

export const setMainModel = (deps: HandlerDeps) =>
  Effect.fn('WebApi.setMainModel')(function* (payload: RequestPayload<'agents.models.setMain'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    const slot = yield* validateLlmSlot(deps, payload.slot)
    if (slot === null) return yield* Effect.fail('Invalid payload')
    yield* sqlite(deps.sql`
      INSERT INTO agent_models (agent_id, default_provider, default_model, reasoning)
      VALUES (${payload.agentId}, ${slot.provider}, ${slot.model}, ${slot.reasoning})
      ON CONFLICT (agent_id) DO UPDATE SET
        default_provider = excluded.default_provider,
        default_model = excluded.default_model,
        reasoning = excluded.reasoning
    `)
    return yield* agentModelsReply(deps.sql, payload.agentId)
  })

export const setCompactionModel = (deps: HandlerDeps) =>
  Effect.fn('WebApi.setCompactionModel')(function* (
    payload: RequestPayload<'agents.models.setCompaction'>,
  ) {
    yield* requireAgent(deps.sql, payload.agentId)
    const slot = yield* validateLlmSlot(deps, payload.slot)
    yield* setSlot(deps, payload.agentId, slot, [
      'compaction_provider',
      'compaction_model',
      'compaction_reasoning',
    ])
    return yield* agentModelsReply(deps.sql, payload.agentId)
  })

export const setUtilityModel = (deps: HandlerDeps) =>
  Effect.fn('WebApi.setUtilityModel')(function* (
    payload: RequestPayload<'agents.models.setUtility'>,
  ) {
    yield* requireAgent(deps.sql, payload.agentId)
    const slot = yield* validateLlmSlot(deps, payload.slot)
    yield* setSlot(deps, payload.agentId, slot, [
      'utility_provider',
      'utility_model',
      'utility_reasoning',
    ])
    return yield* agentModelsReply(deps.sql, payload.agentId)
  })

export const setDecisionModel = (deps: HandlerDeps) =>
  Effect.fn('WebApi.setDecisionModel')(function* (
    payload: RequestPayload<'agents.models.setDecision'>,
  ) {
    yield* requireAgent(deps.sql, payload.agentId)
    const slot = yield* validateDecisionSlot(deps, payload.slot)
    yield* sqlite(deps.sql`
      INSERT INTO agent_models (agent_id, decision_provider, decision_model)
      VALUES (${payload.agentId}, ${slot?.provider ?? null}, ${slot?.model ?? null})
      ON CONFLICT (agent_id) DO UPDATE SET
        decision_provider = excluded.decision_provider,
        decision_model = excluded.decision_model
    `)
    return yield* agentModelsReply(deps.sql, payload.agentId)
  })

export const providersHandlers = (deps: HandlerDeps) => ({
  'providers.list': listProviders(deps),
  'providers.add': addProvider(deps),
  'providers.update': updateProvider(deps),
  'providers.setKey': setProviderKey(deps),
  'providers.remove': removeProvider(deps),
  'providers.refresh': refreshProvider(deps),
  'models.catalog': modelCatalog(deps),
  'models.setEnabled': setModelEnabled(deps),
  'models.setContextLimit': setModelContextLimit(deps),
  'models.setImages': setModelImages(deps),
  'agents.models.get': getAgentModels(deps),
  'agents.models.setMain': setMainModel(deps),
  'agents.models.setCompaction': setCompactionModel(deps),
  'agents.models.setUtility': setUtilityModel(deps),
  'agents.models.setDecision': setDecisionModel(deps),
})
