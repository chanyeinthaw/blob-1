import { request } from '@blob-1/client/api'
import { Atom } from 'effect/reactivity'

import { AppRuntime } from '~/lib/runtime'

/** Loads and caches the bot's General settings across tab switches. */
export const generalPageAtom = AppRuntime.atom(request('general.get', {})).pipe(Atom.keepAlive)

/** Loads and caches token usage summaries keyed by range in days. */
export const usageAtomFor = Atom.family((days: number) =>
  AppRuntime.atom(request('usage.get', { days })).pipe(Atom.keepAlive),
)
