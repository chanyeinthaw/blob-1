import { request } from '@blob-1/client/api'
import { Atom } from 'effect/reactivity'

import { AppRuntime } from '~/lib/runtime'

/** Loads and caches secret metadata and public URL across tab switches. */
export const secretsPageAtom = AppRuntime.atom(request('secrets.list', {})).pipe(Atom.keepAlive)
