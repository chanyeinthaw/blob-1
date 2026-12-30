import type { Html } from 'effect/ui/html'

import type { IconRenderer } from '~/components/icons'
import { cn } from '~/lib/utils'

const byName = (files: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(files).map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1, -4), url]),
  )

const glyphs = {
  line: byName(
    import.meta.glob<string>('../../../../icons/line/*.svg', {
      eager: true,
      query: '?url',
      import: 'default',
    }),
  ),
  solid: byName(
    import.meta.glob<string>('../../../../icons/solid/*.svg', {
      eager: true,
      query: '?url',
      import: 'default',
    }),
  ),
  color: byName(
    import.meta.glob<string>('../../../../icons/color/*.svg', {
      eager: true,
      query: '?url',
      import: 'default',
    }),
  ),
}

/** The pictures in the repository's `icons`, which all of our apps share. */
export type IconName =
  | 'attention'
  | 'backups'
  | 'browser'
  | 'devices'
  | 'discord'
  | 'files'
  | 'general'
  | 'inbox'
  | 'laptop'
  | 'mcp'
  | 'menu'
  | 'models'
  | 'more'
  | 'schedules'
  | 'search'
  | 'secrets'
  | 'server'
  | 'settings'
  | 'skills'
  | 'slack'
  | 'tasks'
  | 'terminal'
  | 'webhooks'

/** The outlined picture, or the filled one, in the text's colour. */
export function LineIcon<M>(
  h: Html.H<M>,
  name: IconName,
  className: string,
  style: 'line' | 'solid' = 'line',
) {
  return h.span
    .attrs({
      'aria-hidden': 'true',
      style: `mask: url("${glyphs[style][name]}") center / contain no-repeat`,
    })
    .class(cn('inline-block shrink-0 bg-current', className))
}

/** The coloured picture, for phones. */
export function ColorIcon<M>(h: Html.H<M>, name: IconName, className: string) {
  return h.img
    .attrs({ src: glyphs.color[name], alt: '', draggable: 'false' })
    .class(cn('shrink-0', className))
}

/** One of them where a page takes any icon. */
export const lineIcon =
  (name: IconName): IconRenderer =>
  (h, options) =>
    LineIcon(h, name, options?.className ?? '')
