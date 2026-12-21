import { Api, apiLayer } from '@blob-1/client/api'
import { mockTransport } from '@blob-1/client/mock'
import { sessionLive, sessionMock } from '@blob-1/client/session'
import { wsTransport } from '@blob-1/client/ws'
import { Effect, Layer, Predicate, Stream } from 'effect'
import { FetchHttpClient, HttpClient } from 'effect/http'
import { KeyValueStore } from 'effect/persistence'
import { Subscription } from 'effect/ui'

const isMock = import.meta.env.VITE_MOCK === '1'

export const sessionLayer = isMock ? sessionMock : sessionLive

export const sharedApiLayer = apiLayer.pipe(Layer.provide(isMock ? mockTransport : wsTransport))

export const browserKvsLayer = KeyValueStore.layerStorage(() => window.localStorage)

export const AppServicesLayer = Layer.mergeAll(
  sharedApiLayer,
  sessionLayer,
  browserKvsLayer,
  FetchHttpClient.layer,
  Layer.succeed(HttpClient.TracerPropagationEnabled, false),
)

export function unauthorizedSubscription<M>(message: M) {
  return Subscription.make(
    'api-unauthorized',
    Stream.unwrap(
      Effect.map(Api, api =>
        api.unauthorized.pipe(
          Stream.filter(unauth => unauth),
          Stream.as(message),
        ),
      ),
    ),
  )
}

export function connectionStatusSubscription<M>(onChange: (connected: boolean) => M) {
  return Subscription.make(
    'api-connection-status',
    Stream.unwrap(Effect.map(Api, api => api.status.pipe(Stream.map(onChange)))),
  )
}

export type DisplayableError =
  | string
  | { readonly message?: string | undefined; readonly connection?: boolean | undefined }

export function formatApiError(error: DisplayableError): string {
  if (Predicate.isString(error)) {
    return error.length > 0 ? error : 'Something went wrong. Try again.'
  }
  if (error.message !== undefined && error.message.length > 0) {
    return error.message
  }
  return 'Something went wrong. Try again.'
}

export function isConnectionError(error: DisplayableError): boolean {
  if (!Predicate.isString(error) && error.connection === true) {
    return true
  }
  const message = formatApiError(error)
  return (
    message === 'Connection lost' ||
    message === 'Connection closed' ||
    message === 'Failed to connect' ||
    message.startsWith('Request timed out:')
  )
}
