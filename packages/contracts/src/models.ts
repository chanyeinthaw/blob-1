import { Schema } from 'effect'
import { EmptyPayload, OkReply } from './shared.ts'

export const Reasoning = Schema.Literals(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
export type Reasoning = typeof Reasoning.Type

export const Slot = Schema.Struct({
  provider: Schema.String,
  model: Schema.String,
  reasoning: Reasoning,
})
export type Slot = typeof Slot.Type

export const DecisionSlot = Schema.Struct({
  provider: Schema.String,
  model: Schema.String,
})
export type DecisionSlot = typeof DecisionSlot.Type

export const ModelInfo = Schema.Struct({
  id: Schema.String,
  /** What the provider calls it, or a readable form of its id. Absent on older servers. */
  name: Schema.optional(Schema.NullOr(Schema.String)),
  context: Schema.NullOr(Schema.Finite),
  limit: Schema.NullOr(Schema.Finite),
  images: Schema.Boolean,
  enabled: Schema.Boolean,
})
export type ModelInfo = typeof ModelInfo.Type

export const ProviderApi = Schema.Literals(['responses', 'completions', 'opencode-go', 'decision'])
export type ProviderApi = typeof ProviderApi.Type

export const ProviderModels = Schema.Struct({
  id: Schema.String,
  /** What to call it. Absent on older servers, as is `account`. */
  name: Schema.optional(Schema.String),
  /** Who is signed in, for ChatGPT. */
  account: Schema.optional(Schema.NullOr(Schema.String)),
  api: ProviderApi,
  models: Schema.Array(ModelInfo),
})
export type ProviderModels = typeof ProviderModels.Type

export const ModelsPayload = Schema.Struct({
  main: Schema.NullOr(Slot),
  compaction: Schema.NullOr(Slot),
  utility: Schema.NullOr(Slot),
  decision: Schema.NullOr(DecisionSlot),
  providers: Schema.Array(ProviderModels),
})
export type ModelsPayload = typeof ModelsPayload.Type

export const ProviderItem = Schema.Struct({
  id: Schema.String,
  name: Schema.optional(Schema.String),
  api: ProviderApi,
  baseUrl: Schema.String,
  apiKey: Schema.Literals(['set', 'missing']),
  modelCount: Schema.Finite,
  /** Who is signed in, for ChatGPT. */
  account: Schema.optional(Schema.NullOr(Schema.String)),
})
export type ProviderItem = typeof ProviderItem.Type

export const ProvidersPayload = Schema.Struct({
  providers: Schema.Array(ProviderItem),
})
export type ProvidersPayload = typeof ProvidersPayload.Type

export const modelRequests = {
  'models.get': { request: EmptyPayload, reply: ModelsPayload },
  'models.setMain': {
    request: Schema.Struct({
      provider: Schema.String,
      model: Schema.String,
      reasoning: Schema.optional(Reasoning),
    }),
    reply: OkReply,
  },
  'models.setCompaction': {
    request: Schema.Struct({
      provider: Schema.optional(Schema.String),
      model: Schema.optional(Schema.String),
      reasoning: Schema.optional(Reasoning),
    }),
    reply: OkReply,
  },
  'models.setUtility': {
    request: Schema.Struct({
      provider: Schema.optional(Schema.String),
      model: Schema.optional(Schema.String),
      reasoning: Schema.optional(Reasoning),
    }),
    reply: OkReply,
  },
  'models.setDecision': {
    request: Schema.Struct({
      provider: Schema.optional(Schema.String),
      model: Schema.optional(Schema.String),
    }),
    reply: OkReply,
  },
  'models.setEnabled': {
    request: Schema.Struct({
      provider: Schema.String,
      model: Schema.String,
      enabled: Schema.Boolean,
    }),
    reply: OkReply,
  },
  'models.setLimit': {
    request: Schema.Struct({
      provider: Schema.String,
      model: Schema.String,
      limit: Schema.NullOr(Schema.Finite),
    }),
    reply: OkReply,
  },
  'models.setImages': {
    request: Schema.Struct({
      provider: Schema.String,
      model: Schema.String,
      images: Schema.Boolean,
    }),
    reply: OkReply,
  },
  'providers.list': { request: EmptyPayload, reply: ProvidersPayload },
  'providers.add': {
    request: Schema.Struct({
      id: Schema.String,
      api: ProviderApi,
      baseUrl: Schema.String,
      apiKey: Schema.optional(Schema.String),
      models: Schema.optional(Schema.Array(Schema.String)),
    }),
    reply: OkReply,
  },
  /**
   * Begins a sign-in with ChatGPT: again for the account of the provider `id`, or for another one. `port` is where a
   * native app listens for the browser.
   */
  'providers.startChatgpt': {
    request: Schema.Struct({
      port: Schema.optional(Schema.Int),
      id: Schema.optional(Schema.String),
    }),
    reply: Schema.Struct({ url: Schema.String }),
  },
  /** Ends it with the whole address the browser came back to. */
  'providers.finishChatgpt': {
    request: Schema.Struct({ address: Schema.String }),
    reply: OkReply,
  },
  'providers.setApi': {
    request: Schema.Struct({ id: Schema.String, api: ProviderApi }),
    reply: OkReply,
  },
  'providers.setKey': {
    request: Schema.Struct({ id: Schema.String, apiKey: Schema.String }),
    reply: OkReply,
  },
  'providers.clearKey': { request: Schema.Struct({ id: Schema.String }), reply: OkReply },
  'providers.remove': { request: Schema.Struct({ id: Schema.String }), reply: OkReply },
  'providers.refresh': {
    request: Schema.Struct({ id: Schema.optional(Schema.String) }),
    reply: Schema.Struct({ count: Schema.Finite }),
  },
} as const
