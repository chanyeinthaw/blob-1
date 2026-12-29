import { type FileDetail, WebAttachment } from '@blob-1/contracts'
import { Schema } from 'effect'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Dialog } from 'effect/ui/kit'

import {
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  FolderIcon,
  XIcon,
} from '~/components/icons'
import { focusRingClassName } from '~/components/layout/Page'
import { buttonClass, dialogBackdropClass, topLayerResetClass } from '~/components/ui/styles'
import { FileQuery, queryValue } from '~/lib/queries'
import { cn } from '~/lib/utils'
import { AppRoute } from '~/routes'

import { downloadUrl, fileIcon, formatBytes, isImageFile, previewUrl } from './fileLook'
import { FilePreview } from './FilePreview'

const isDeleted = (file: WebAttachment) => file.deleted === true
const isShown = (file: WebAttachment) => isImageFile(file) && !isDeleted(file)

const AttachMessage = UiSchema.TaggedEnum({
  Opened: { id: Schema.String },
  Stepped: { delta: Schema.Int },
  Closed: {},
})
type H = Html.H<typeof AttachMessage.Type>

/** The message's files in the order the viewer goes through them. Pictures are named by id alone. */
const viewable = (images: ReadonlyArray<string>, files: ReadonlyArray<WebAttachment>) => [
  ...images.map(id => ({ id, name: '', size: 0 })),
  ...files.filter(file => !isDeleted(file)),
]

const iconLinkClass = buttonClass({
  variant: 'ghost',
  size: 'icon',
  className: 'size-10 shrink-0 text-muted-foreground md:size-7',
})

function downloadLink(h: H, file: { readonly id: string; readonly name: string }) {
  return h.a
    .attrs({
      href: downloadUrl(file.id),
      download: file.name,
      'aria-label': `Download ${file.name}`,
    })
    .class(iconLinkClass)
    .children(DownloadIcon(h, { className: 'size-4 md:size-3.5', strokeWidth: 1.75 }))
}

/** A picture that says nothing but itself, as the owner sends them. */
function thumbnail(h: H, id: string, i: number) {
  return h.button
    .key(id)
    .attrs({ type: 'button', 'aria-label': `Open image ${i + 1}` })
    .class(
      cn(
        'block max-w-full shrink-0 rounded-2xl rounded-br-md border bg-white p-1',
        focusRingClassName,
      ),
    )
    .on('click', AttachMessage.Opened({ id }))
    .children(
      h.img
        .attrs({ draggable: 'false', loading: 'lazy', src: previewUrl(id), alt: '' })
        .class('max-h-40 max-w-full rounded-xl object-contain sm:max-w-52'),
    )
}

function pictureCard(h: H, file: WebAttachment) {
  return h.div
    .key(file.id)
    .class(
      'overflow-hidden rounded-[10px] border border-border bg-card shadow-[var(--shadow-card)]',
    )
    .children(
      h.button
        .attrs({ type: 'button', 'aria-label': `Open ${file.name}` })
        .class(cn('block w-full bg-muted/30', focusRingClassName))
        .on('click', AttachMessage.Opened({ id: file.id }))
        .children(
          h.img
            .attrs({ src: previewUrl(file.id), alt: '', loading: 'lazy', draggable: 'false' })
            .class('max-h-60 w-full object-contain'),
        ),
      h.div
        .class('flex items-center gap-2 border-t border-border/70 py-0.5 pr-1 pl-3')
        .children(
          h.span
            .class('min-w-0 flex-1 truncate text-[12px] font-medium text-foreground')
            .children(file.name),
          h.span
            .class('shrink-0 text-[11px] text-muted-foreground tabular-nums')
            .children(formatBytes(file.size)),
          downloadLink(h, file),
        ),
    )
}

/** A file that is gone. While something is known of it, it leads there. */
function goneCard(h: H, file: WebAttachment) {
  const isKnown = file.known === true
  const className =
    'flex h-11 items-center gap-2.5 rounded-[8px] border border-border px-3 text-muted-foreground md:h-9'
  const content = [
    fileIcon(h, file.name, 'size-4 opacity-50 grayscale'),
    h.span.class('min-w-0 flex-1 truncate text-[13px]').children(file.name),
    h.span.class('shrink-0 text-[11px]').children(isKnown ? 'File removed' : 'Deleted'),
  ]
  if (!isKnown)
    return h.div
      .key(file.id)
      .class(className)
      .children(...content)
  return h.a
    .key(file.id)
    .attrs({ href: AppRoute.File.href({ params: { id: file.id } }) })
    .class(
      cn(
        className,
        'transition-colors hover:border-foreground/20 hover:bg-muted/40',
        focusRingClassName,
      ),
    )
    .children(...content)
}

function fileCard(h: H, file: WebAttachment) {
  if (isDeleted(file)) return goneCard(h, file)
  return h.div
    .key(file.id)
    .class(
      'flex h-11 items-center rounded-[8px] border border-border bg-card pr-1 transition-colors hover:border-foreground/20 hover:bg-muted/40 md:h-9',
    )
    .children(
      h.button
        .attrs({ type: 'button', 'aria-label': `Open ${file.name}` })
        .class(
          cn(
            'flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-[8px] pr-2 pl-3 text-left',
            focusRingClassName,
          ),
        )
        .on('click', AttachMessage.Opened({ id: file.id }))
        .children(
          fileIcon(h, file.name, 'size-4'),
          h.span
            .class('min-w-0 flex-1 truncate text-[13px] font-medium text-foreground')
            .children(file.name),
          h.span
            .class('shrink-0 text-[11px] text-muted-foreground tabular-nums')
            .children(formatBytes(file.size)),
        ),
      downloadLink(h, file),
    )
}

/** The open file with its name, which for a picture the server tells. */
function named(listed: ReturnType<typeof viewable>[number] | undefined, known?: FileDetail) {
  if (listed === undefined || listed.name !== '') return listed
  return known?.file ?? { ...listed, name: 'Image' }
}

/** The files a message carries. Any of them opens in a viewer over the page. */
export const Attachments = Html.component({
  name: 'Attachments',
  props: Schema.Struct({
    /** Ids of pictures. */
    images: Schema.Array(Schema.String),
    files: Schema.Array(WebAttachment),
    /** On the right, as what the owner sent. */
    atEnd: Schema.optional(Schema.Boolean),
  }),
  model: Schema.Struct({
    openId: Schema.NullOr(Schema.String),
  }),
  message: AttachMessage,
  queries: {
    /** Pictures say only their ids, so the server tells the name. */
    named: {
      query: FileQuery,
      args: ({ props, model }) =>
        model.openId !== null && props.images.includes(model.openId)
          ? { id: model.openId }
          : undefined,
    },
  },
}).make({
  init: () => ({ openId: null }),
  update: {
    Opened: (_, { id }) => ({ openId: id }),
    Closed: () => ({ openId: null }),
    Stepped: ($, { delta }) => {
      const list = viewable($.props.images, $.props.files)
      const index = list.findIndex(file => file.id === $.model.openId)
      const next = list[(index + delta + list.length) % Math.max(1, list.length)]
      return index < 0 || next === undefined ? $.model : { openId: next.id }
    },
  },
  view: (h, model) => {
    const { images, files, atEnd } = h.props
    const pictures = files.filter(isShown)
    const documents = files.filter(file => !isShown(file))
    const list = viewable(images, files)
    const index = list.findIndex(file => file.id === model.openId)
    const open = named(list[index], queryValue(h.queries.named))

    return h.div
      .class(cn('flex max-w-full flex-col gap-1.5', atEnd ? 'items-end' : 'items-start'))
      .children(
        images.length > 0
          ? h.div
              .class(cn('flex max-w-full flex-wrap gap-1.5', atEnd && 'justify-end'))
              .children(images.map((id, i) => thumbnail(h, id, i)))
          : null,
        pictures.length > 0
          ? h.div
              .class(cn('grid w-full grid-cols-1 gap-2.5', pictures.length > 1 && 'sm:grid-cols-2'))
              .children(pictures.map(file => pictureCard(h, file)))
          : null,
        documents.length > 0
          ? h.div
              .class('flex w-full flex-col gap-1.5')
              .children(documents.map(file => fileCard(h, file)))
          : null,
        Dialog(h, {
          props: { open: open !== undefined },
          onEmit: {
            RequestedOpen: () => undefined,
            RequestedClose: () => AttachMessage.Closed(),
            Settled: () => undefined,
          },
          view: dialog =>
            dialog.portal(h.div)?.children(
              dialog.backdrop(h.div)?.class(dialogBackdropClass) ?? null,
              dialog
                .viewport(h.div)
                .class(cn('fixed inset-0 z-50 size-full', topLayerResetClass))
                .children(
                  dialog
                    .popup(h.div)
                    .class(
                      'fixed inset-0 z-50 m-auto flex max-w-[1100px] flex-col overflow-hidden bg-background text-foreground shadow-[var(--shadow-dialog)] outline-none max-md:pt-[env(safe-area-inset-top)] max-md:[--mobile-nav-clearance:env(safe-area-inset-bottom)] md:inset-x-12 md:inset-y-9 md:rounded-[12px]',
                    )
                    .on('keydown', ({ key }) => {
                      if (key === 'ArrowLeft') return AttachMessage.Stepped({ delta: -1 })
                      if (key === 'ArrowRight') return AttachMessage.Stepped({ delta: 1 })
                      return undefined
                    })
                    .children(
                      open === undefined
                        ? null
                        : h.div.class('contents').children(
                            h.div
                              .class(
                                'flex h-14 shrink-0 items-center gap-0.5 border-b border-border/70 pr-2 pl-4 md:h-11',
                              )
                              .children(
                                dialog
                                  .title(h.h2)
                                  .class(
                                    'min-w-0 flex-1 truncate text-[16px] font-semibold md:text-[13.5px]',
                                  )
                                  .children(open.name),
                                ...(list.length < 2 ? [] : steps(h, index, list.length)),
                                h.a
                                  .attrs({
                                    href: AppRoute.File.href({ params: { id: open.id } }),
                                    'aria-label': 'Show in Files',
                                  })
                                  .class(iconLinkClass)
                                  .children(
                                    FolderIcon(h, {
                                      className: 'size-4 md:size-3.5',
                                      strokeWidth: 1.75,
                                    }),
                                  ),
                                downloadLink(h, open),
                                dialog
                                  .close(h.button.attrs({ type: 'button', 'aria-label': 'Close' }))
                                  .class(iconLinkClass)
                                  .children(XIcon(h, { className: 'size-4', strokeWidth: 1.75 })),
                              ),
                            FilePreview(h, {
                              key: open.id,
                              props: {
                                id: open.id,
                                name: open.name,
                                size: open.size,
                                hasRoom: false,
                              },
                            }),
                          ),
                    ),
                ),
            ) ?? h.text(''),
        }),
      )
  },
})

function steps(h: H, index: number, count: number) {
  const step = (delta: number, label: string, icon: typeof ChevronLeftIcon) =>
    h.button
      .attrs({ type: 'button', 'aria-label': label })
      .class(iconLinkClass)
      .on('click', AttachMessage.Stepped({ delta }))
      .children(icon(h, { className: 'size-4', strokeWidth: 1.75 }))
  return [
    step(-1, 'Previous file', ChevronLeftIcon),
    h.span
      .class('shrink-0 text-xs text-muted-foreground tabular-nums')
      .children(`${index + 1} of ${count}`),
    step(1, 'Next file', ChevronRightIcon),
  ]
}
