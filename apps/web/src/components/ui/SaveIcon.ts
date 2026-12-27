import type { Html } from 'effect/ui/html'

import { buttonClass } from './styles'

/** Saves Blob-1's icon, for the pages where a new bot or app gets one. */
export function SaveIcon<M>(h: Html.H<M>) {
  return h.a
    .attrs({ href: '/blob-1-icon.png', download: 'blob-1-icon.png' })
    .class(buttonClass({ variant: 'outline', size: 'sm' }))
    .children('Save Icon')
}
