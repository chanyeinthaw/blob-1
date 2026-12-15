import { request } from '@blob-1/client/api'
import { Effect } from 'effect'
import { Atom } from 'effect/reactivity'

import { AppRuntime } from '~/lib/runtime'

/** Loads and caches both model roles/catalog and provider records in parallel. */
export const modelsPageAtom = AppRuntime.atom(
  Effect.all(
    {
      models: request('models.get', {}),
      providers: request('providers.list', {}),
    },
    { concurrency: 'unbounded' },
  ),
).pipe(Atom.keepAlive)
