import type { Html } from 'effect/ui/html'

import { cn } from '~/lib/utils'

const blobPath =
  'M43.6,-58.9C55.7,-49.6,64,-35.5,68.6,-20.1C73.3,-4.7,74.2,12,67.9,25.3C61.6,38.6,48,48.6,33.2,56.4C18.4,64.2,2.3,69.8,-14.4,69.4C-31.1,68.9,-48.3,62.3,-58.6,49.8C-68.9,37.3,-72.2,18.6,-70.8,1.4C-69.4,-15.8,-63.3,-31.6,-52.6,-41.4C-41.9,-51.2,-26.6,-55,-11.9,-61.8C2.8,-68.6,31.5,-68.2,43.6,-58.9Z'

export function BlobTile<M>(h: Html.H<M>, className?: string) {
  return h.span
    .class(
      cn(
        'grid size-6 shrink-0 place-items-center rounded-[6px] bg-primary text-primary-foreground',
        className,
      ),
    )
    .children(
      h.svg
        .attrs({ viewBox: '-80 -80 160 160', 'aria-hidden': 'true' })
        .class('pointer-events-none size-1/2')
        .children(h.path.attrs({ d: blobPath, fill: 'currentColor' })),
    )
}

/** The logo's shape alone, in the text's colour. */
export function BlobMark<M>(h: Html.H<M>, className: string) {
  return h.svg
    .attrs({ viewBox: '-74 -74 148 148', 'aria-hidden': 'true' })
    .class(cn('pointer-events-none', className))
    .children(h.path.attrs({ d: blobPath, fill: 'currentColor' }))
}

/**
 * The logo with eyes: closed while Blob-1 rests, open while it works. When lively it moves by itself, at rest now and
 * then and at work all the time. `styles.css` has the moves.
 */
export function BlobFace<M>(
  h: Html.H<M>,
  options: {
    readonly mood: 'awake' | 'asleep' | 'sorry'
    readonly lively?: boolean | undefined
    readonly className: string
  },
) {
  const eyes = options.className.includes('text-primary') ? '#fff' : 'var(--background)'
  return h.svg
    .attrs({
      viewBox: '-74 -74 148 148',
      'aria-hidden': 'true',
      'data-mood': options.mood,
      'data-lively': options.lively === true ? '' : undefined,
    })
    .class(cn('blob-face pointer-events-none overflow-visible', options.className))
    .children(
      h.path.attrs({ d: blobPath, fill: 'currentColor' }),
      h.g.class('blob-eyes').children(
        h.g
          .class('blob-open')
          .attrs({ fill: eyes })
          .children(
            h.circle.attrs({ cx: '-18', cy: '-8', r: '8' }),
            h.circle.attrs({ cx: '20', cy: '-8', r: '8' }),
          ),
        h.path.class('blob-shut').attrs({
          d: 'M-30-10q12 11 24 0M8-10q12 11 24 0',
          stroke: eyes,
          'stroke-width': '6.5',
          'stroke-linecap': 'round',
          fill: 'none',
        }),
      ),
    )
}
