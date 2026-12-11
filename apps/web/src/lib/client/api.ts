import {
  type ReplyPayload,
  type RequestPayload,
  type RequestType,
  type ServerPushFrame,
  type WebApiRpcs,
} from '@blob-1/contracts'
import { Context, Effect, Layer, Predicate, Schema, Stream } from 'effect'
import type { RpcClient } from 'effect/rpc'

export class ApiError extends Schema.TaggedError<ApiError, { readonly brand: unique symbol }>()(
  'ApiError',
  {
    message: Schema.String,
  },
) {}

export type DataEvent = ServerPushFrame | { readonly type: 'resync' }

export type ApiClient = Readonly<{
  request: <K extends RequestType>(
    type: K,
    payload: RequestPayload<K>,
  ) => Effect.Effect<ReplyPayload<K>, ApiError>
  status: Stream.Stream<boolean>
  unauthorized: Stream.Stream<boolean>
  events: Stream.Stream<DataEvent>
}>

export class Api extends Context.Service<Api, ApiClient>()('@blob-1/web/lib/client/api') {}

export type TransportService = ApiClient

export class Transport extends Context.Service<Transport, TransportService>()(
  '@blob-1/web/lib/client/api/Transport',
) {}

type RpcRequester<E, K extends RequestType> = (
  payload: RequestPayload<K>,
) => Effect.Effect<ReplyPayload<K>, string | E>

type RpcRequesters<E> = { readonly [K in RequestType]: RpcRequester<E, K> }

export const rpcRequesters = <E>(client: RpcClient.RpcClient<WebApiRpcs, E>) =>
  ({
    'agents.list': payload => client['agents.list'](payload),
    'agents.create': payload => client['agents.create'](payload),
    'agents.rename': payload => client['agents.rename'](payload),
    'providers.list': payload => client['providers.list'](payload),
    'providers.add': payload => client['providers.add'](payload),
    'providers.setKey': payload => client['providers.setKey'](payload),
    'providers.remove': payload => client['providers.remove'](payload),
    'models.catalog': payload => client['models.catalog'](payload),
    'models.setEnabled': payload => client['models.setEnabled'](payload),
    'agents.models.get': payload => client['agents.models.get'](payload),
    'agents.models.setMain': payload => client['agents.models.setMain'](payload),
    'agents.models.setCompaction': payload => client['agents.models.setCompaction'](payload),
    'agents.models.setUtility': payload => client['agents.models.setUtility'](payload),
    'agents.models.setDecision': payload => client['agents.models.setDecision'](payload),
    'plugins.list': payload => client['plugins.list'](payload),
    'plugins.setEnabled': payload => client['plugins.setEnabled'](payload),
    'plugins.rollback': payload => client['plugins.rollback'](payload),
    'plugins.reload': payload => client['plugins.reload'](payload),
    'chat.history': payload => client['chat.history'](payload),
    'chat.send': payload => client['chat.send'](payload),
  }) satisfies RpcRequesters<E>

export const rpcRequest = <E, K extends RequestType>(
  requesters: RpcRequesters<E>,
  type: K,
  payload: RequestPayload<K>,
) => requesters[type](payload)

export const toApiError = (error: string | { readonly message: string }) =>
  new ApiError({ message: Predicate.isString(error) ? error : error.message })

const makeApi = Effect.gen(function* () {
  const transport = yield* Transport
  return Api.of({
    request: transport.request,
    status: transport.status,
    unauthorized: transport.unauthorized,
    events: transport.events,
  })
})

export const apiLayer: Layer.Layer<Api, never, Transport> = Layer.effect(Api, makeApi)

export const request = <K extends RequestType>(type: K, payload: RequestPayload<K>) =>
  Effect.flatMap(Api, api => api.request(type, payload))
