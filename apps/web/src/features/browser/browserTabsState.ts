import { request } from '@blob-1/client/api'
import { Atom } from 'effect/reactivity'

import { AppRuntime, botScopeFromInstanceKey } from '~/lib/runtime'

/** Loads and caches the browser tabs belonging to one bot instance. */
export const browserTabsAtomFor = Atom.family((instanceKey: string) =>
  AppRuntime.atom(request('browser.tabs', botScopeFromInstanceKey(instanceKey))).pipe(
    Atom.keepAlive,
  ),
)

/** Loads one tab thumbnail. Keyed by `<instanceKey>/<tab>` so each card polls only its own image. */
export const browserThumbnailAtomFor = Atom.family((key: string) => {
  const sep = key.lastIndexOf('/')
  return AppRuntime.atom(
    request('browser.thumbnail', {
      ...botScopeFromInstanceKey(key.slice(0, sep)),
      tab: key.slice(sep + 1),
    }),
  )
})
