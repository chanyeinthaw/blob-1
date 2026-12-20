import { request } from '@blob-1/client/api'
import { Atom } from 'effect/reactivity'

import { AppRuntime } from '~/lib/runtime'

/** Loads and caches OpenUI surface source by message ID. */
export const generatedAtom = Atom.family((id: number) =>
  AppRuntime.atom(request('chat.surface', { id })),
)

/** Shared draft text for the Web Chat composer so OpenUI Reply buttons can populate it. */
export const draftAtom = Atom.make('').pipe(Atom.keepAlive)

/** Per-thread draft text so switching threads preserves unsent replies. */
export const threadDraftAtomFor = Atom.family((_threadId: number) => Atom.make(''))
