import { request } from '@blob-1/client/api'
import { Atom } from 'effect/reactivity'

import { AppRuntime } from '~/lib/runtime'

/** Loads and caches the latest page of Web Chat history across tab switches. */
export const webchatPageAtom = AppRuntime.atom(request('chat.history', { limit: 60 })).pipe(
  Atom.keepAlive,
)

/** Loads the latest page of replies for a specific Web Chat thread. */
export const threadPageAtomFor = Atom.family((threadId: number) =>
  AppRuntime.atom(request('chat.thread', { threadId, limit: 60 })),
)
