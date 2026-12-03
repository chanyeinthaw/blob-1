import { request } from '@blob-1/client/api'
import { Atom } from 'effect/reactivity'

import { AppRuntime } from '~/lib/runtime'

/** Loads and caches the backup configuration and status across tab switches. */
export const backupsPageAtom = AppRuntime.atom(request('backup.get', {})).pipe(Atom.keepAlive)
