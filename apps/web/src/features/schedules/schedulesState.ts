import { request } from '@blob-1/client/api'
import { Atom } from 'effect/reactivity'

import { AppRuntime } from '~/lib/runtime'

/** Loads and caches schedules, watches, check-in config, and timezone across tab switches. */
export const schedulesPageAtom = AppRuntime.atom(request('schedules.get', {})).pipe(Atom.keepAlive)

/** Loads calendar occurrences for a visible `[from, to]` UTC range. */
export const occurrencesAtomFor = Atom.family((key: string) => {
  const [fromStr, toStr] = key.split(':')
  return AppRuntime.atom(
    request('schedules.occurrences', { from: Number(fromStr), to: Number(toStr) }),
  ).pipe(Atom.keepAlive)
})
