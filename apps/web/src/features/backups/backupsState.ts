import { request } from '@blob-1/client/api'
import { Atom } from 'effect/reactivity'

import { AppRuntime } from '~/lib/runtime'

/** Loads and caches backup configuration and latest run status. */
export const backupsPageAtom = AppRuntime.atom(request('backups.get', {})).pipe(Atom.keepAlive)
