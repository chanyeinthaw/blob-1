import { request } from '@blob-1/client/api'
import { Atom } from 'effect/reactivity'

import { AppRuntime } from '~/lib/runtime'

/** Loads and caches the registered extension list across tab switches. */
export const extensionsPageAtom = AppRuntime.atom(request('extensions.list', { icons: true })).pipe(
  Atom.keepAlive,
)

/** Loads recent stdout/stderr lines for a local or thread extension. */
export const extensionLogsAtomFor = Atom.family((id: string) =>
  AppRuntime.atom(request('extensions.logs', { id, lines: 150 })),
)
