import type { ChatMessage } from '@blob-1/contracts'
import { ChatMessage as ChatMessageSchema } from '@blob-1/contracts'
import { Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { SearchIcon, XIcon } from '~/components/icons'
import { focusRingClassName } from '~/components/layout/Page'
import { ChatSearchQuery, queryErrorMessage } from '~/lib/queries'
import { cn } from '~/lib/utils'

import { AttachSearchInput } from './chatMounts'
import { formatShortTime } from './ChatParts'

const SearchMessage = UiSchema.TaggedEnum({
  Typed: { value: Schema.String },
  ClickedResult: { message: ChatMessageSchema },
  ClickedClose: {},
})

export const SearchPanelEvents = UiSchema.TaggedEnum({
  Closed: {},
  Opened: { message: ChatMessageSchema },
})

/** The part of `text` around the first match, and the match itself. */
function excerpt(text: string, query: string): readonly [string, string, string] {
  const flat = text.replaceAll(/\*\*|`/g, '').replaceAll(/\s+/g, ' ')
  const at = flat.toLowerCase().indexOf(query.toLowerCase())
  if (at === -1) return [flat.slice(0, 160), '', '']
  const start = at > 40 ? flat.lastIndexOf(' ', at - 30) + 1 : 0
  const end = at + query.length
  return [
    `${start > 0 ? '…' : ''}${flat.slice(start, at)}`,
    flat.slice(at, end),
    flat.slice(end, end + 120),
  ]
}

/** Finds messages in the chat and its threads, beside the chat where a thread would be. */
export const SearchPanel = Html.component({
  name: 'SearchPanel',
  model: Schema.Struct({ query: Schema.String }),
  message: SearchMessage,
  events: SearchPanelEvents,
  queries: {
    results: {
      query: ChatSearchQuery,
      args: ({ model }) => {
        const query = model.query.trim()
        return query === '' ? undefined : { query, limit: 50 }
      },
      debounce: '200 millis',
    },
  },
}).make({
  init: () => ({ query: '' }),
  update: {
    Typed: ($, { value }) => $.evolve({ query: value }),
    ClickedResult: ($, { message }) => $.emit(SearchPanelEvents.Opened({ message })),
    ClickedClose: $ => $.emit(SearchPanelEvents.Closed()),
  },
  view: (h, model) => {
    const query = model.query.trim()
    const result = h.queries.results
    const messages = AsyncResult.isSuccess(result) ? result.value.messages : null
    const note =
      query === ''
        ? null
        : AsyncResult.isFailure(result)
          ? queryErrorMessage(result, 'Search failed')
          : messages !== null && messages.length === 0
            ? 'No matching messages'
            : null
    return h.aside
      .attrs({ 'aria-label': 'Search' })
      .class(
        'linear-canvas fixed inset-0 z-30 flex min-h-0 flex-col overflow-hidden pt-[env(safe-area-inset-top)] md:static md:z-auto md:w-[280px] md:shrink-0 md:pt-0',
      )
      .children(
        h.header
          .class('flex h-11 shrink-0 items-center gap-2 border-b border-border px-3')
          .children(
            SearchIcon(h, { className: 'size-3.5 shrink-0 text-muted-foreground' }),
            h.input
              .attrs({
                type: 'search',
                'aria-label': 'Search messages',
                placeholder: 'Search messages…',
              })
              .value(model.query)
              .class(
                'h-full min-w-0 flex-1 bg-transparent text-[16px] outline-none md:text-[13px] [&::-webkit-search-cancel-button]:hidden',
              )
              .on('input', ({ value }) => SearchMessage.Typed({ value }))
              .onMount(AttachSearchInput().pipe(Mount.map(() => SearchMessage.ClickedClose()))),
            h.button
              .attrs({ type: 'button', 'aria-label': 'Close search' })
              .class(
                cn('grid size-7 place-items-center rounded-md hover:bg-accent', focusRingClassName),
              )
              .on('click', SearchMessage.ClickedClose())
              .children(XIcon(h, { className: 'size-3.5 text-muted-foreground' })),
          ),
        note !== null
          ? h.p.class('px-3 py-3 text-xs text-muted-foreground').children(note)
          : h.div
              .class('min-h-0 flex-1 overflow-y-auto')
              .children((messages ?? []).map(message => resultRow(h, message, query))),
      )
  },
})

function resultRow(h: Html.H<typeof SearchMessage.Type>, message: ChatMessage, query: string) {
  const [before, match, after] = excerpt(message.text, query)
  const inThread = (message.threadId ?? null) !== null
  return h.button
    .key(String(message.id))
    .attrs({ type: 'button' })
    .class(
      cn(
        'flex w-full flex-col gap-0.5 border-b border-border/70 px-3 py-2 text-left hover:bg-accent/70',
        focusRingClassName,
      ),
    )
    .on('click', SearchMessage.ClickedResult({ message }))
    .children(
      h.span
        .class('flex w-full items-baseline gap-2 text-xs text-muted-foreground')
        .children(
          h.span
            .class('min-w-0 flex-1 truncate font-medium')
            .children(
              `${message.bot ? 'Blob-1' : 'You'}${inThread ? ` · ${message.threadTitle || 'Thread'}` : ''}`,
            ),
          h.span.class('shrink-0 tabular-nums').children(formatShortTime(message.createdAt)),
        ),
      h.span
        .class('line-clamp-3 text-[13px] leading-5 break-words')
        .children(
          before,
          h.mark.class('rounded-sm bg-primary/15 text-foreground').children(match),
          after,
        ),
    )
}
