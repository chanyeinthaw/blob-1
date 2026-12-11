import type { ChangeTopic } from '@blob-1/contracts'
import { useAtomValue } from '@effect/atom-react'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { useEffect, useState } from 'react'

import { changeCountAtom, chatEventCountAtom } from './runtime.ts'

export function matchCached<A, E, R>(
  result: AsyncResult.AsyncResult<A, E>,
  handlers: {
    readonly onInitial: () => R
    readonly onFailure: (failure: AsyncResult.Failure<A, E>) => R
    readonly onSuccess: (value: A) => R
  },
) {
  return AsyncResult.match(result, {
    onInitial: handlers.onInitial,
    onFailure: failure =>
      Option.match(failure.previousSuccess, {
        onSome: previous => handlers.onSuccess(previous.value),
        onNone: () => handlers.onFailure(failure),
      }),
    onSuccess: success => handlers.onSuccess(success.value),
  })
}

const useCountRefresh = (count: number, refresh: () => void) => {
  const [baseline] = useState(count)
  useEffect(() => {
    if (count !== baseline) refresh()
  }, [baseline, count, refresh])
}

export function useChangeRefresh(topic: ChangeTopic, refresh: () => void) {
  const count = AsyncResult.getOrElse(useAtomValue(changeCountAtom(topic)), () => 0)
  useCountRefresh(count, refresh)
}

export function useChatEventRefresh(agentId: string, refresh: () => void) {
  const count = AsyncResult.getOrElse(useAtomValue(chatEventCountAtom(agentId)), () => 0)
  useCountRefresh(count, refresh)
}
