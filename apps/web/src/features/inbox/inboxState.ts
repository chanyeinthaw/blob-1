import { request } from '@blob-1/client/api'
import { Effect } from 'effect'
import { Atom } from 'effect/reactivity'

import { AppRuntime } from '~/lib/runtime'

/** Loads and caches the latest page of open Inbox items across route switches. */
export const inboxPageAtom = AppRuntime.atom(request('inbox.list', { limit: 50 })).pipe(
  Atom.keepAlive,
)

/** Loads archived (Done) Inbox items and threads. */
export const inboxArchiveAtom = AppRuntime.atom(
  request('inbox.list', { limit: 100, status: 'done' }),
)

/** Searches across both open and archived Inbox notifications and threads. */
export const inboxSearchAtomFor = Atom.family((query: string) =>
  AppRuntime.atom(request('inbox.list', { limit: 100, status: 'all', query })),
)

/** Loads a single Inbox notification by ID for direct links to older items. */
export const inboxItemAtomFor = Atom.family((id: number) =>
  AppRuntime.atom(request('inbox.get', { id })),
)

/** Marks a single Inbox item done without blocking rapid clicks on other items. */
export const markInboxReadAtom = AppRuntime.fn(
  Effect.fnUntraced(function* (id: number) {
    yield* request('inbox.read', { id }).pipe(Effect.ignore)
  }),
)

/** Moves an archived Inbox notification or thread back to the open Inbox. */
export const reopenInboxAtom = AppRuntime.fn(
  Effect.fnUntraced(function* (id: number) {
    yield* request('inbox.reopen', { id }).pipe(Effect.ignore)
  }),
)
