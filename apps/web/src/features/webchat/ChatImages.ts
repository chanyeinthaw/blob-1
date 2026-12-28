import { Effect, Schema, Stream } from 'effect'
import { Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Dialog } from 'effect/ui/kit'

import { ChevronLeftIcon, ChevronRightIcon, XIcon } from '~/components/icons'
import { topLayerResetClass } from '~/components/ui/styles'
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

const GalleryMessage = UiSchema.TaggedEnum({
  Opened: { index: Schema.Int },
  Closed: {},
  Stepped: { delta: Schema.Int },
  ToggledZoom: {},
})

export const ChatImageGallery = Html.component({
  name: 'ChatImageGallery',
  props: Schema.Struct({
    images: Schema.Array(Schema.String),
  }),
  model: Schema.Struct({
    index: Schema.NullOr(Schema.Int),
    zoomed: Schema.Boolean,
  }),
  message: GalleryMessage,
}).make({
  init: () => ({ index: null, zoomed: false }),
  update: {
    Opened: (_, { index }) => ({ index, zoomed: false }),
    Closed: () => ({ index: null, zoomed: false }),
    Stepped: ($, { delta }) => {
      if ($.model.index === null || $.props.images.length === 0) return $.model
      const len = $.props.images.length
      return { index: ($.model.index + delta + len) % len, zoomed: false }
    },
    ToggledZoom: $ => $.evolve({ zoomed: z => !z }),
  },
  view: (h, model) => {
    const items = h.props.images
    const current = model.index === null ? undefined : items[model.index]
    return h.div.class('max-w-full').children(
      h.div.class('flex max-w-full flex-wrap justify-end gap-1.5').children(
        items.map((item, i) =>
          h.div
            .key(item)
            .class('relative max-w-full shrink-0')
            .children(
              h.button
                .attrs({ type: 'button', 'aria-label': 'Preview image ' + String(i + 1) })
                .class(
                  'block max-w-full cursor-zoom-in rounded-2xl rounded-br-md border bg-white p-1',
                )
                .on('click', GalleryMessage.Opened({ index: i }))
                .children(
                  h.img
                    .attrs({
                      draggable: 'false',
                      loading: 'lazy',
                      src: '/api/images/' + item,
                      alt: 'Attached image',
                    })
                    .class('max-h-40 max-w-full rounded-xl object-contain sm:max-w-52'),
                ),
            ),
        ),
      ),
      Dialog(h, {
        props: { open: current !== undefined },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => GalleryMessage.Closed(),
          Settled: () => undefined,
        },
        view: dialog =>
          dialog.portal(h.div)?.children(
            dialog
              .backdrop(h.div)
              ?.class('fixed inset-0 z-50 m-0 size-full border-0 bg-black/85 p-0') ?? null,
            dialog
              .viewport(h.div)
              .class(`fixed inset-0 z-50 size-full ${topLayerResetClass}`)
              .children(
                dialog
                  .popup(h.div)
                  .class(
                    'fixed inset-0 z-50 flex items-center justify-center text-white outline-none',
                  )
                  .on('keydown', ({ key }) => {
                    if (key === 'ArrowLeft') return GalleryMessage.Stepped({ delta: -1 })
                    if (key === 'ArrowRight') return GalleryMessage.Stepped({ delta: 1 })
                    return undefined
                  })
                  .children(
                    dialog.title(h.h2).class('sr-only').children('Image preview'),
                    current !== undefined
                      ? h.button
                          .attrs({
                            type: 'button',
                            'aria-label': model.zoomed ? 'Reset zoom' : 'Zoom in',
                          })
                          .class('relative m-auto shrink-0 overflow-auto')
                          .on('click', GalleryMessage.ToggledZoom())
                          .children(
                            h.img
                              .attrs({
                                draggable: 'false',
                                src: '/api/images/' + current,
                                alt: 'Attached image',
                              })
                              .class(
                                model.zoomed
                                  ? 'max-h-none max-w-none cursor-zoom-out'
                                  : 'max-h-[88dvh] max-w-[90vw] cursor-zoom-in object-contain',
                              ),
                          )
                      : null,
                    dialog
                      .close(
                        h.button.attrs({ type: 'button', 'aria-label': 'Close image preview' }),
                      )
                      .class(
                        'absolute top-4 right-4 rounded-full bg-black/50 p-2 hover:bg-black/80',
                      )
                      .children(XIcon(h, { className: 'size-5' })),
                    items.length > 1
                      ? h.div.children(
                          h.button
                            .attrs({ type: 'button', 'aria-label': 'Previous image' })
                            .class(
                              'absolute top-1/2 left-3 -translate-y-1/2 rounded-full bg-black/50 p-2',
                            )
                            .on('click', GalleryMessage.Stepped({ delta: -1 }))
                            .children(ChevronLeftIcon(h, { className: 'size-5' })),
                          h.button
                            .attrs({ type: 'button', 'aria-label': 'Next image' })
                            .class(
                              'absolute top-1/2 right-3 -translate-y-1/2 rounded-full bg-black/50 p-2',
                            )
                            .on('click', GalleryMessage.Stepped({ delta: 1 }))
                            .children(ChevronRightIcon(h, { className: 'size-5' })),
                          h.div
                            .class(
                              'absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-black/60 px-3 py-1 text-xs',
                            )
                            .children(`${(model.index ?? 0) + 1} / ${items.length}`),
                        )
                      : null,
                  ),
              ),
          ) ?? h.text(''),
      }),
    )
  },
})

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
            : h.span.class('grid size-7 shrink-0 place-items-center').children(
                fileIcon(h, item.name, {
                  className: 'size-4 text-muted-foreground',
                  strokeWidth: 1.75,
                }),
              ),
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
