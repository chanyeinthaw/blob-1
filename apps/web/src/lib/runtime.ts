import { Api, apiLayer } from '@blob-1/client/api'
import { mockTransport } from '@blob-1/client/mock'
import { sessionLive, sessionMock } from '@blob-1/client/session'
import { wsTransport } from '@blob-1/client/ws'
import { Effect, Layer, Predicate, Stream } from 'effect'
import { Subscription } from 'effect/ui'
import { Toaster } from 'effect/ui/kit'

const isMock = import.meta.env.VITE_MOCK === '1'

export const sessionLayer = isMock ? sessionMock : sessionLive

export const sharedApiLayer = apiLayer.pipe(Layer.provide(isMock ? mockTransport : wsTransport))

export const AppServicesLayer = Layer.mergeAll(sharedApiLayer, sessionLayer)

export function changeSubscription<M>(topic: string, message: M) {
  return Subscription.make('api-change', topic, t =>
    Stream.unwrap(
      Effect.map(Api, api =>
        api.changes.pipe(
          Stream.filter(change => change.type === 'resync' || change.topic === t),
          Stream.as(message),
        ),
      ),
    ),
  )
}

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

export type ToasterService = Toaster['Service']

export function notifySuccess(toaster: ToasterService, title: string) {
  return toaster.add({ id: `toast-${crypto.randomUUID()}`, title, type: 'success' })
}

export function notifyError(toaster: ToasterService, title: string) {
  return toaster.add({
    id: `toast-${crypto.randomUUID()}`,
    title,
    type: 'error',
    priority: 'high',
  })
}

export type DisplayableError = string | { readonly message?: string }

export function formatApiError(error: DisplayableError): string {
  if (Predicate.isString(error)) {
    return error.length > 0 ? error : 'Something went wrong. Try again.'
  }
  if (error.message !== undefined && error.message.length > 0) {
    return error.message
  }
  return 'Something went wrong. Try again.'
}
