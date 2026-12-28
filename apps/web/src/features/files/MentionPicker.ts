import { StoredFile } from '@blob-1/contracts'
import { Effect, Queue, Schema, Stream } from 'effect'
import { Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { focusRingClassName } from '~/components/layout/Page'
import { FilesQuery, queryValue } from '~/lib/queries'
import { cn } from '~/lib/utils'

import { fileIcon, formatBytes, isImageFile, previewUrl } from './fileLook'

type Key = 'up' | 'down' | 'pick' | 'close'
const KEYS = new Map<string, Key>([
  ['ArrowUp', 'up'],
  ['ArrowDown', 'down'],
  ['Enter', 'pick'],
  ['Tab', 'pick'],
  ['Escape', 'close'],
])

/** While the picker is open, these keys belong to it and not to the composer that has the cursor. */
const AttachPickerKeys = Mount.makeStream('AttachPickerKeys', {}, () =>
  Stream.callback<Key>(
    Effect.fnUntraced(function* (queue) {
      const onKeyDown = (event: KeyboardEvent) => {
        const key = KEYS.get(event.key)
        if (key === undefined || event.isComposing || event.shiftKey) return
        event.preventDefault()
        event.stopPropagation()
        Queue.offerUnsafe(queue, key)
      }
      yield* Effect.acquireRelease(
        Effect.sync(() => document.addEventListener('keydown', onKeyDown, true)),
        () => Effect.sync(() => document.removeEventListener('keydown', onKeyDown, true)),
      )
    }),
  ),
)

const PickerMessage = UiSchema.TaggedEnum({
  Pressed: { key: Schema.Literals(['up', 'down', 'pick', 'close']) },
  Clicked: { file: StoredFile },
  Searched: {},
})

export const MentionEvents = UiSchema.TaggedEnum({
  Picked: { file: StoredFile },
  Closed: {},
})

/** The files that `@words` in a composer may mean. Nothing shows when there are none. */
export const MentionPicker = Html.component({
  name: 'MentionPicker',
  props: Schema.Struct({ words: Schema.String }),
  model: Schema.Struct({ index: Schema.Int }),
  message: PickerMessage,
  events: MentionEvents,
  queries: {
    files: {
      query: FilesQuery,
      args: ({ props }) => ({ words: props.words, limit: 6 }),
    },
  },
}).make({
  init: () => ({ index: 0 }),
  onPropsChange: (next, prev) => (next.words === prev.words ? undefined : PickerMessage.Searched()),
  update: {
    Searched: () => ({ index: 0 }),
    Clicked: ($, { file }) => $.emit(MentionEvents.Picked({ file })),
    Pressed: ($, { key }) => {
      const files = queryValue($.queries.files)?.files ?? []
      if (key === 'close') return $.emit(MentionEvents.Closed())
      if (key === 'pick') {
        const file = files[$.model.index]
        return file === undefined ? $.model : $.emit(MentionEvents.Picked({ file }))
      }
      const step = key === 'down' ? 1 : -1
      return { index: ($.model.index + step + files.length) % Math.max(1, files.length) }
    },
  },
  view: (h, model) => {
    const files = queryValue(h.queries.files)?.files ?? []
    if (files.length === 0) return h.div.class('hidden')
    return h.div
      .attrs({ role: 'listbox', 'aria-label': 'Files' })
      .class(
        'pointer-events-auto flex flex-col gap-0.5 rounded-[14px] border border-border bg-card p-1 shadow-[var(--shadow-popover)] md:rounded-[10px]',
      )
      .onMount(AttachPickerKeys().pipe(Mount.map(key => PickerMessage.Pressed({ key }))))
      .children(
        files.map((file, i) =>
          h.button
            .key(file.id)
            .attrs({
              type: 'button',
              role: 'option',
              'aria-selected': i === model.index ? 'true' : 'false',
            })
            .class(
              cn(
                'flex h-11 w-full items-center gap-2.5 rounded-[10px] px-2.5 text-left hover:bg-accent md:h-8 md:rounded-[7px]',
                i === model.index && 'bg-accent',
                focusRingClassName,
              ),
            )
            .on('click', PickerMessage.Clicked({ file }))
            .children(
              isImageFile(file)
                ? h.img
                    .attrs({ src: previewUrl(file.id), alt: '', loading: 'lazy' })
                    .class('size-5 shrink-0 rounded-[4px] object-cover')
                : h.span.class('grid size-5 shrink-0 place-items-center').children(
                    fileIcon(h, file.name, {
                      className: 'size-4 text-muted-foreground',
                      strokeWidth: 1.75,
                    }),
                  ),
              h.span
                .class('min-w-0 flex-1 truncate text-[15px] font-medium md:text-[13px]')
                .children(file.name),
              h.span
                .class('shrink-0 text-[11px] text-muted-foreground tabular-nums')
                .children(formatBytes(file.size)),
            ),
        ),
      )
  },
})
