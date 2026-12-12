import { useAtomValue } from '@effect/atom-react'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { useEffect, useRef, useState } from 'react'

import { changeCountAtom } from './runtime'

export function matchCached<A, E, R>(
  result: AsyncResult.AsyncResult<A, E>,
  handlers: {
    readonly onInitial: () => R
    readonly onFailure: (failure: AsyncResult.Failure<A, E>) => R
    readonly onSuccess: (value: A) => R
  },
): R {
  return AsyncResult.match(result, {
    onInitial: handlers.onInitial,
    onFailure: failure =>
      Option.match(failure.previousSuccess, {
        onSome: prev => handlers.onSuccess(prev.value),
        onNone: () => handlers.onFailure(failure),
      }),
    onSuccess: success => handlers.onSuccess(success.value),
  })
}

export function useBackgroundRefresh(refresh: () => void, hadCachedValue: boolean) {
  const shouldRefresh = useRef(hadCachedValue)
  useEffect(() => {
    if (shouldRefresh.current) {
      refresh()
    }
  }, [refresh])
}

export function useChangeRefresh(topic: string, refresh: () => void) {
  const count = AsyncResult.getOrElse(useAtomValue(changeCountAtom(topic)), () => 0)
  const [baseline] = useState(count)
  useEffect(() => {
    if (count !== baseline) refresh()
  }, [baseline, count, refresh])
}
