import { Effect, Schema, Stream } from 'effect'
import { Mount } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { XIcon } from '~/components/icons'
import { fileIcon, formatBytes } from '~/features/files/fileLook'

import type { Attached } from './attached'

export const AttachFilePreview = Mount.makeStream(
  'AttachFilePreview',
  { args: { file: Schema.instanceOf(File) } },
  (node: HTMLImageElement, { file }, changes) =>
    Stream.unwrap(
      Effect.gen(function* () {
        let currentUrl: string | null = null
        const setFile = (f: File) => {
          if (currentUrl !== null) URL.revokeObjectURL(currentUrl)
          currentUrl = URL.createObjectURL(f)
          node.src = currentUrl
        }
        yield* Effect.acquireRelease(
          Effect.sync(() => setFile(file)),
          () =>
            Effect.sync(() => {
              if (currentUrl !== null) {
                URL.revokeObjectURL(currentUrl)
                currentUrl = null
              }
            }),
        )
        yield* Stream.runForEach(changes, next => Effect.sync(() => setFile(next.file))).pipe(
          Effect.forkScoped,
        )
        return Stream.never
      }),
    ),
)

/** The files of the message being written. Once it is sent they say how far each upload is. */
export function PendingFilesStrip<M>(
  h: Html.H<M>,
  options: {
    readonly files: ReadonlyArray<Attached>
    readonly sending: boolean
    readonly onRemove: (index: number) => M
  },
) {
  const { files, sending, onRemove } = options
  return h.div.class('flex gap-2 overflow-x-auto p-1.5').children(
    files.map((item, i) =>
      h.div
        .key(item.key)
        .class(
          'flex h-10 max-w-[220px] shrink-0 items-center gap-2 rounded-[8px] border border-border bg-card pr-1 pl-1.5',
        )
        .children(
          item.file !== null && item.file.type.startsWith('image/')
            ? h.img
                .attrs({ draggable: 'false', alt: '' })
                .class('size-7 shrink-0 rounded-[5px] object-cover')
                .onMount(AttachFilePreview({ file: item.file }))
            : h.span
                .class('grid size-7 shrink-0 place-items-center')
                .children(fileIcon(h, item.name, 'size-4')),
          h.span
            .class('flex min-w-0 flex-col')
            .children(
              h.span.class('truncate text-[12px] leading-4 font-medium').children(item.name),
              h.span
                .class('text-[11px] leading-[14px] text-muted-foreground tabular-nums')
                .children(
                  sending && item.file !== null
                    ? `${item.size === 0 ? 100 : Math.floor((item.at / item.size) * 100)}%`
                    : formatBytes(item.size),
                ),
            ),
          h.button
            .attrs({ type: 'button', 'aria-label': `Remove ${item.name}` })
            .disabled(sending)
            .class(
              'grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:invisible md:size-6',
            )
            .on('click', onRemove(i))
            .children(XIcon(h, { className: 'size-3.5' })),
        ),
    ),
  )
}
