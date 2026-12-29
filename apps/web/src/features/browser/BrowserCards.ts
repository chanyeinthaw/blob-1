import { Api } from '@blob-1/client/api'
import type { BrowserAsk, BrowserAsks, BrowserInstall } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { CheckIcon, DownloadIcon, GlobeIcon, XIcon } from '~/components/icons'
import { focusRingClassName } from '~/components/layout/Page'
import { BrowserAsksQuery, queryValue } from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'

import { PageScreen } from './PageScreen'

const CardsMessage = UiSchema.TaggedEnum({
  Opened: { id: Schema.String },
  Closed: {},
  Clicked: { id: Schema.String, yes: Schema.Boolean },
  Answered: {},
  Failed: { error: Schema.String },
})

export class AnswerBrowser extends Command.Service<AnswerBrowser>()('browser/Answer', {
  args: { id: Schema.String, yes: Schema.Boolean },
  success: CardsMessage,
  invalidates: () => [BrowserAsksQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return args =>
        api.request('browser.answer', args).pipe(
          Effect.match({
            onSuccess: () => CardsMessage.Answered(),
            onFailure: err => CardsMessage.Failed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

/** What the browser needs from the owner, over the composer: a yes to install it, or a hand on a page. */
export const BrowserCards = Html.component({
  name: 'BrowserCards',
  model: Schema.Struct({
    open: Schema.NullOr(Schema.String),
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: CardsMessage,
  queries: { asks: { query: BrowserAsksQuery, args: () => ({}) } },
}).make({
  init: () => ({ open: null, busy: false, error: null }),
  update: {
    Opened: ($, { id }) => $.evolve({ open: id, error: null }),
    Closed: $ => $.evolve({ open: null }),
    Clicked: ($, args) =>
      $.model.busy ? $.model : $.evolve({ busy: true, error: null }).run(AnswerBrowser.make(args)),
    Answered: $ => $.evolve({ busy: false, open: null }),
    Failed: ($, { error }) => $.evolve({ busy: false, error }),
  },
  view: (h, model) => {
    const data = queryValue(h.queries.asks)
    const asks = data?.asks ?? []
    const open = asks.find(ask => ask.id === model.open)
    const progress = data === undefined ? null : progressOf(data.install)
    return h.div.class('flex flex-wrap gap-1.5 empty:hidden').children(
      ...asks.map(ask =>
        ask.kind === 'install'
          ? installPill(h, ask, data?.size ?? '', model.busy)
          : handoffPill(h, ask),
      ),
      progress === null
        ? null
        : h.output
            .key('install')
            .class(cn(pillClassName, 'px-2.5 text-muted-foreground'))
            .children(
              DownloadIcon(h, { className: 'size-3 shrink-0 text-primary' }),
              h.span.class('truncate tabular-nums').children(progress),
            ),
      model.error === null
        ? null
        : h.p
            .key('error')
            .attrs({ role: 'alert' })
            .class('self-center text-[13px] text-destructive md:text-xs')
            .children(model.error),
      open === undefined
        ? null
        : PageScreen(h, {
            key: `page-${open.id}`,
            props: {
              id: open.id,
              title: open.title,
              host: open.host,
              isKept: false,
              busy: model.busy,
              error: model.error,
            },
            onEmit: {
              Minimized: () => CardsMessage.Closed(),
              Ended: () => CardsMessage.Closed(),
              Answered: ({ yes }) => CardsMessage.Clicked({ id: open.id, yes }),
            },
          }),
    )
  },
})

/** Whether there is anything over the composer. */
export const hasBrowserCards = (data: BrowserAsks | undefined): boolean =>
  data !== undefined && (data.asks.length > 0 || progressOf(data.install) !== null)

export function progressOf({ stage, done, total }: BrowserInstall): string | null {
  if (stage === 'unpacking') return 'Installing browser'
  if (stage !== 'downloading') return null
  return total === 0
    ? 'Downloading browser'
    : `Downloading browser ${Math.floor((done / total) * 100)}%`
}

type H = Html.H<typeof CardsMessage.Type>

const pillClassName =
  'pointer-events-auto inline-flex h-8 max-w-full min-w-0 items-center gap-1.5 rounded-full border border-border bg-card text-[13px] shadow-[var(--shadow-card)] md:h-6 md:text-xs'

function handoffPill(h: H, ask: BrowserAsk) {
  return h.button
    .key(ask.id)
    .attrs({ type: 'button', 'aria-haspopup': 'dialog' })
    .class(cn(pillClassName, 'px-2.5 hover:bg-accent', focusRingClassName))
    .on('click', CardsMessage.Opened({ id: ask.id }))
    .children(
      GlobeIcon(h, { className: 'size-3 shrink-0 text-primary' }),
      h.span.class('truncate').children(ask.title),
    )
}

function installPill(h: H, ask: BrowserAsk, size: string, busy: boolean) {
  const choice = (yes: boolean) =>
    h.button
      .attrs({ type: 'button', 'aria-label': yes ? 'Install' : 'Do not install' })
      .disabled(busy)
      .class(
        cn(
          'grid size-6 shrink-0 place-items-center rounded-full hover:bg-accent md:size-4',
          yes ? 'text-primary' : 'mr-1 text-muted-foreground hover:text-foreground',
          focusRingClassName,
        ),
      )
      .on('click', CardsMessage.Clicked({ id: ask.id, yes }))
      .children(yes ? CheckIcon(h, { className: 'size-3' }) : XIcon(h, { className: 'size-3' }))
  return h.div
    .key(ask.id)
    .attrs({ role: 'group', 'aria-label': ask.title })
    .class(cn(pillClassName, 'pl-2.5'))
    .children(
      GlobeIcon(h, { className: 'size-3 shrink-0 text-primary' }),
      h.span.class('truncate').children(ask.title),
      h.span.class('shrink-0 text-muted-foreground').children(size),
      h.span.class('inline-flex items-center gap-0.5').children(choice(true), choice(false)),
    )
}
