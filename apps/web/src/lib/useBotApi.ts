import { Api, type ApiClient } from '@blob-1/client/api'
import { useAtomValue } from '@effect/atom-react'
import { Context } from 'effect'
import { AsyncResult } from 'effect/reactivity'

import { botRuntimeFor } from './runtime'

/** Resolves the shared, bot-scoped API client for imperative browser-stream plumbing. */
export function useBotApi(instanceKey: string): ApiClient | null {
  const result = useAtomValue(botRuntimeFor(instanceKey))
  const services = AsyncResult.getOrElse(result, () => null)
  return services === null ? null : Context.get(services, Api)
}
