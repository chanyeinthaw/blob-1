import { request } from '@blob-1/client/api'
import { Atom } from 'effect/reactivity'

import { AppRuntime } from '~/lib/runtime'

export const SECRET_NAME = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/

/** Loads and caches secret metadata and public URL across tab switches. */
export const secretsPageAtom = AppRuntime.atom(request('secrets.list', {})).pipe(Atom.keepAlive)
