import { Effect, Schema, Stream } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { FolderIcon } from '~/components/icons'
import { EmptyState } from '~/components/layout/Page'
import { LinesSkeleton } from '~/components/layout/Skeleton'
import { MarkdownView } from '~/components/ui/Markdown'
import { buttonClass } from '~/components/ui/styles'
import { FileTextQuery, queryErrorMessage, queryValue } from '~/lib/queries'
import { cn } from '~/lib/utils'

import { downloadUrl, fileIcon, fileView, previewUrl } from './fileLook'

/** Numbered lines. Built by hand, because a log may have tens of thousands. */
const AttachLines = Mount.makeStream(
  'AttachLines',
  { args: { text: Schema.String } },
  (node: HTMLPreElement, { text }, changes) => {
    const show = (value: string) => {
      const lines = value.replace(/\n$/, '').split('\n')
      node.replaceChildren(
        ...lines.map(line => {
          const row = document.createElement('div')
          row.textContent = line
          return row
        }),
      )
    }
    return Stream.unwrap(
      Effect.gen(function* () {
        show(text)
        yield* Stream.runForEach(changes, next => Effect.sync(() => show(next.text))).pipe(
          Effect.forkScoped,
        )
        return Stream.never
      }),
    )
  },
)

/** Gives the browser's own PDF viewer the file. The server's address for it is sealed, which stops that viewer. */
const AttachPdf = Mount.makeStream(
  'AttachPdf',
  { args: { id: Schema.String } },
  (node: HTMLIFrameElement, { id }) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const bytes = yield* Effect.promise(signal =>
          fetch(previewUrl(id), { signal }).then(response => response.arrayBuffer()),
        )
        const url = yield* Effect.acquireRelease(
          Effect.sync(() => URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))),
          made => Effect.sync(() => URL.revokeObjectURL(made)),
        )
        node.src = url
        return Stream.never
      }),
    ),
)

/** Opens a page's links in a new tab, and leaves room under what floats over its end. */
const pageFoot = (hasRoom: boolean) =>
  `${hasRoom ? '<style>html{padding-bottom:96px!important}</style>' : ''}<script>addEventListener('click',e=>{const a=e.target.closest?.('a[href]');if(a&&!a.getAttribute('href').startsWith('#'))a.target='_blank'},true)</script>`

/** A file as it looks. `hasRoom` keeps its end clear of a composer that floats over it. */
export const FilePreview = Html.component({
  name: 'FilePreview',
  props: Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    size: Schema.Finite,
    hasRoom: Schema.Boolean,
  }),
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({ Ignored: {} }),
  queries: {
    text: {
      query: FileTextQuery,
      args: ({ props }) => {
        const view = fileView(props)
        return view === 'markdown' || view === 'text' || view === 'html'
          ? { id: props.id }
          : undefined
      },
    },
  },
}).make({
  init: () => ({}),
  update: { Ignored: $ => $.model },
  view: h => {
    const { id, name, hasRoom } = h.props
    const view = fileView(h.props)
    const room = hasRoom && 'pb-[calc(5.75rem+var(--mobile-nav-clearance))] md:pb-20'

    if (view === 'image') {
      return h.div
        .class(cn('flex min-h-0 flex-1 bg-muted p-4', room))
        .children(
          h.img
            .attrs({ src: previewUrl(id), alt: name, draggable: 'false' })
            .class('m-auto max-h-full max-w-full rounded-[8px] object-contain'),
        )
    }
    if (view === 'none') {
      return h.div
        .class(
          cn(
            'flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-[15px] text-muted-foreground md:text-[13px]',
            room,
          ),
        )
        .children(
          fileIcon(h, name, 'size-7'),
          'No preview',
          h.a
            .attrs({ href: downloadUrl(id), download: name })
            .class(buttonClass({ variant: 'outline', size: 'sm' }))
            .children('Download'),
        )
    }
    if (view === 'pdf') {
      return h.div
        .class(cn('flex min-h-0 flex-1 flex-col', room))
        .children(
          h.iframe
            .attrs({ 'aria-label': name })
            .class('min-h-0 w-full flex-1 border-0')
            .onMount(AttachPdf({ id })),
        )
    }

    const text = queryValue(h.queries.text)
    if (text === undefined) {
      return AsyncResult.isFailure(h.queries.text)
        ? EmptyState(h, {
            icon: FolderIcon,
            text: queryErrorMessage(h.queries.text, 'Could not open this file'),
          })
        : h.div.class('flex-1 p-5').children(LinesSkeleton(h))
    }
    if (view === 'html') {
      // Without `allow-same-origin` the page has no part in this one: not its session, nor what it stores.
      return h.iframe
        .attrs({
          'aria-label': name,
          sandbox: 'allow-scripts allow-popups allow-popups-to-escape-sandbox',
          referrerpolicy: 'no-referrer',
          srcdoc: text + pageFoot(hasRoom),
        })
        .class('min-h-0 w-full flex-1 border-0 bg-white')
    }
    return h.div
      .class('min-h-0 flex-1 overflow-auto overscroll-contain')
      .children(
        view === 'markdown'
          ? h.div
              .class(cn('mx-auto w-full max-w-[728px] px-5 pt-5 md:px-6', !hasRoom && 'pb-6', room))
              .children(
                MarkdownView(
                  h,
                  text,
                  'file-markdown text-[16px] leading-[1.6] [overflow-wrap:anywhere] md:text-[14px]',
                ),
              )
          : h.pre
              .class(cn('file-lines pt-3.5', !hasRoom && 'pb-3.5', room))
              .onMount(AttachLines({ text })),
      )
  },
})
