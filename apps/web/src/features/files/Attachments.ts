import { WebAttachment } from '@blob-1/contracts'
import { Schema } from 'effect'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Dialog } from 'effect/ui/kit'

import { DownloadIcon, XIcon } from '~/components/icons'
import { topLayerResetClass } from '~/components/ui/styles'

import { downloadUrl, fileIcon, formatBytes, isImageFile, previewUrl } from './fileLook'

const isDeleted = (file: WebAttachment) => file.deleted === true
const isShown = (file: WebAttachment) => isImageFile(file) && !isDeleted(file)

const AttachMessage = UiSchema.TaggedEnum({
  OpenedPreview: { file: WebAttachment },
  ClosedPreview: {},
})

function deletedCard(h: Html.H<typeof AttachMessage.Type>, file: WebAttachment) {
  return h.div
    .key(file.id)
    .class(
      'flex items-center gap-2.5 rounded-[8px] border border-border px-3 py-2 text-muted-foreground',
    )
    .children(
      fileIcon(h, file.name, { className: 'size-4 shrink-0', strokeWidth: 1.75 }),
      h.span.class('min-w-0 flex-1 truncate text-[13px]').children(file.name),
      h.span.class('shrink-0 text-[11px]').children('Deleted'),
    )
}

/** The files a message carries: images as pictures, all else as cards to download. */
export const Attachments = Html.component({
  name: 'Attachments',
  props: Schema.Struct({
    files: Schema.Array(WebAttachment),
  }),
  model: Schema.Struct({
    preview: Schema.NullOr(WebAttachment),
  }),
  message: AttachMessage,
}).make({
  init: () => ({ preview: null }),
  update: {
    OpenedPreview: (_, { file }) => ({ preview: file }),
    ClosedPreview: () => ({ preview: null }),
  },
  view: (h, model) => {
    const files = h.props.files
    if (files.length === 0) return h.div.class('hidden')
    const images = files.filter(isShown)
    const documents = files.filter(file => !isShown(file))
    const preview = model.preview

    return h.div.class('flex flex-col gap-2.5').children(
      images.length > 0
        ? h.div
            .class(
              images.length === 1
                ? 'grid grid-cols-1 gap-2.5'
                : 'grid grid-cols-1 gap-2.5 sm:grid-cols-2',
            )
            .children(
              images.map(file =>
                h.div
                  .key(file.id)
                  .class(
                    'group overflow-hidden rounded-[10px] border border-border bg-card shadow-[var(--shadow-card)]',
                  )
                  .children(
                    h.button
                      .attrs({ type: 'button', 'aria-label': `Preview ${file.name}` })
                      .class('block w-full cursor-zoom-in bg-muted/30')
                      .on('click', AttachMessage.OpenedPreview({ file }))
                      .children(
                        h.img
                          .attrs({
                            src: previewUrl(file.id),
                            alt: file.name,
                            loading: 'lazy',
                            draggable: 'false',
                          })
                          .class('max-h-60 w-full object-contain'),
                      ),
                    h.div
                      .class(
                        'flex items-center justify-between gap-2 border-t border-border/70 px-3 py-1.5',
                      )
                      .children(
                        h.span
                          .class('truncate text-[12px] font-medium text-foreground')
                          .children(file.name),
                        h.div.class('flex shrink-0 items-center gap-2').children(
                          h.span
                            .class('text-[11px] text-muted-foreground tabular-nums')
                            .children(formatBytes(file.size)),
                          h.a
                            .attrs({
                              href: downloadUrl(file.id),
                              download: file.name,
                              'aria-label': `Download ${file.name}`,
                            })
                            .class(
                              'grid size-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
                            )
                            .children(
                              DownloadIcon(h, { className: 'size-3.5', strokeWidth: 1.75 }),
                            ),
                        ),
                      ),
                  ),
              ),
            )
        : null,
      documents.length > 0
        ? h.div.class('flex flex-col gap-1.5').children(
            documents.map(file =>
              isDeleted(file)
                ? deletedCard(h, file)
                : h.a
                    .key(file.id)
                    .attrs({ href: downloadUrl(file.id), download: file.name })
                    .class(
                      'group flex items-center gap-2.5 rounded-[8px] border border-border bg-card px-3 py-2 transition-colors hover:border-foreground/20 hover:bg-muted/40',
                    )
                    .children(
                      fileIcon(h, file.name, {
                        className: 'size-4 shrink-0 text-muted-foreground',
                        strokeWidth: 1.75,
                      }),
                      h.span
                        .class('min-w-0 flex-1 truncate text-[13px] font-medium text-foreground')
                        .children(file.name),
                      h.span
                        .class('shrink-0 text-[11px] text-muted-foreground tabular-nums')
                        .children(formatBytes(file.size)),
                      DownloadIcon(h, {
                        className:
                          'size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground',
                        strokeWidth: 1.75,
                      }),
                    ),
            ),
          )
        : null,
      Dialog(h, {
        props: { open: preview !== null },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => AttachMessage.ClosedPreview(),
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
                    'fixed inset-0 z-50 flex flex-col items-center justify-center p-6 text-white outline-none',
                  )
                  .children(
                    dialog
                      .title(h.h2)
                      .class('sr-only')
                      .children(preview?.name ?? 'Attachment'),
                    preview !== null
                      ? h.div.class('contents').children(
                          h.div.class('absolute top-4 right-4 flex items-center gap-2').children(
                            h.a
                              .attrs({
                                href: downloadUrl(preview.id),
                                download: preview.name,
                                'aria-label': `Download ${preview.name}`,
                              })
                              .class(
                                'rounded-full bg-black/50 p-2 text-white transition-colors hover:bg-black/80',
                              )
                              .children(DownloadIcon(h, { className: 'size-4' })),
                            dialog
                              .close(
                                h.button.attrs({
                                  type: 'button',
                                  'aria-label': 'Close attachment preview',
                                }),
                              )
                              .class(
                                'rounded-full bg-black/50 p-2 text-white transition-colors hover:bg-black/80',
                              )
                              .children(XIcon(h, { className: 'size-4' })),
                          ),
                          h.img
                            .attrs({ src: previewUrl(preview.id), alt: preview.name })
                            .class('max-h-[84dvh] max-w-[90vw] rounded-lg object-contain'),
                          h.p
                            .class('mt-3 text-xs text-white/80')
                            .children(`${preview.name} · ${formatBytes(preview.size)}`),
                        )
                      : null,
                  ),
              ),
          ) ?? h.text(''),
      }),
    )
  },
})
