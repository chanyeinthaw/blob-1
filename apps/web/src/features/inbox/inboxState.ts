import { request } from '@blob-1/client/api'
import { Effect } from 'effect'
import { Atom } from 'effect/reactivity'

import { AppRuntime } from '~/lib/runtime'

/** Loads and caches the latest page of Inbox notifications across route switches. */
export const inboxPageAtom = AppRuntime.atom(request('inbox.list', { limit: 50 })).pipe(
  Atom.keepAlive,
)

/** Loads a single Inbox notification by ID for direct links to older items. */
export const inboxItemAtomFor = Atom.family((id: number) =>
  AppRuntime.atom(request('inbox.get', { id })),
)

/** Marks a single Inbox item read without blocking or cancelling rapid clicks on other items. */
export const markInboxReadAtom = AppRuntime.fn(
  Effect.fnUntraced(function* (id: number) {
    yield* request('inbox.read', { id }).pipe(Effect.ignore)
  }),
)
