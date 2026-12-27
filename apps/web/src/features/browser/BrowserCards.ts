import { Api } from '@blob-1/client/api'
import type { BrowserAsk, BrowserAsks, BrowserInstall } from '@blob-1/contracts'
import { Effect, Queue, Schema, Stream } from 'effect'
import { Command, Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  DownloadIcon,
  GlobeIcon,
  LockIcon,
  RotateCwIcon,
  XIcon,
} from '~/components/icons'
import { focusRingClassName } from '~/components/layout/Page'
import { buttonClass } from '~/components/ui/styles'
import { BrowserAsksQuery, queryValue } from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'

import { openScreen, type ScreenEvent } from './screen'

const Order = Schema.Struct({ to: Schema.Literals(['back', 'reload']), seq: Schema.Int })

const CardsMessage = UiSchema.TaggedEnum({
  Opened: { id: Schema.String },
  Minimized: {},
  ToggledMenu: {},
  Ordered: { to: Schema.Literals(['back', 'reload']) },
  Moved: { host: Schema.String },
  Ended: {},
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

/** What happens on the page is the page's, so the app behind it must not hear of it. */
const keep = (event: Event) => event.stopPropagation()

/** Shows a page in the element, over everything else and only as high as a phone's keyboard leaves. */
const AttachScreen = Mount.makeStream(
  'AttachScreen',
  { args: { ask: Schema.String, order: Schema.NullOr(Order) } },
  (node: HTMLDivElement, initial, changes) =>
    Stream.callback<ScreenEvent>(
      Effect.fnUntraced(function* (queue) {
        const cover = node.closest<HTMLElement>('[popover]')
        const viewport = window.visualViewport
        const fit = () => {
          if (cover === null || viewport === null) return
          cover.style.height = `${viewport.height}px`
          cover.style.top = `${viewport.offsetTop}px`
        }
        const screen = yield* Effect.acquireRelease(
          Effect.sync(() => {
            cover?.showPopover()
            for (const name of ['touchstart', 'touchmove', 'touchend', 'pointerdown'] as const)
              cover?.addEventListener(name, keep, { passive: true })
            fit()
            viewport?.addEventListener('resize', fit)
            viewport?.addEventListener('scroll', fit)
            return openScreen(node, initial.ask, event => Queue.offerUnsafe(queue, event))
          }),
          opened =>
            Effect.sync(() => {
              viewport?.removeEventListener('resize', fit)
              viewport?.removeEventListener('scroll', fit)
              opened.close()
            }),
        )
        let seq = initial.order?.seq ?? 0
        yield* Stream.runForEach(changes, ({ order }) =>
          Effect.sync(() => {
            if (order === null || order.seq === seq) return
            seq = order.seq
            screen.go(order.to)
          }),
        ).pipe(Effect.forkScoped)
      }),
    ),
)

const mapScreenEvent = (event: ScreenEvent) =>
  event._tag === 'Moved' ? CardsMessage.Moved({ host: event.host }) : CardsMessage.Ended()

/** What the browser needs from the owner, over the composer: a yes to install it, or a hand on a page. */
export const BrowserCards = Html.component({
  name: 'BrowserCards',
  model: Schema.Struct({
    open: Schema.NullOr(Schema.String),
    host: Schema.String,
    order: Schema.NullOr(Order),
    menu: Schema.Boolean,
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: CardsMessage,
  queries: { asks: { query: BrowserAsksQuery, args: () => ({}) } },
}).make({
  init: () => ({ open: null, host: '', order: null, menu: false, busy: false, error: null }),
  update: {
    Opened: ($, { id }) => $.evolve({ open: id, host: '', order: null, menu: false, error: null }),
    Minimized: $ => $.evolve({ open: null, menu: false }),
    ToggledMenu: $ => $.evolve({ menu: !$.model.menu }),
    Ordered: ($, { to }) =>
      $.evolve({ menu: false, order: { to, seq: ($.model.order?.seq ?? 0) + 1 } }),
    Moved: ($, { host }) => $.evolve({ host }),
    Ended: $ => $.evolve({ open: null, menu: false }),
    Clicked: ($, args) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, menu: false, error: null }).run(AnswerBrowser.make(args)),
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
      open === undefined ? null : pageCover(h, open, model),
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

interface CoverState {
  readonly host: string
  readonly order: typeof Order.Type | null
  readonly menu: boolean
  readonly busy: boolean
  readonly error: string | null
}

function pageCover(h: H, ask: BrowserAsk, state: CoverState) {
  const host = state.host || ask.host
  const iconButton = (
    label: string,
    icon: typeof XIcon,
    message: typeof CardsMessage.Type,
    className = '',
  ) =>
    h.button
      .attrs({ type: 'button', 'aria-label': label })
      .class(buttonClass({ variant: 'ghost', size: 'icon', className }))
      .on('click', message)
      .children(icon(h, { className: 'size-5 md:size-4' }))
  const dismiss = CardsMessage.Clicked({ id: ask.id, yes: false })
  const address = h.span
    .class('flex min-w-0 items-center justify-center gap-1 text-muted-foreground')
    .children(
      LockIcon(h, { className: 'size-2.5 shrink-0' }),
      h.span.class('truncate').children(host),
    )
  const row = (label: string, message: typeof CardsMessage.Type) =>
    h.button
      .attrs({ type: 'button', role: 'menuitem' })
      .class('flex h-11 w-full items-center rounded-[10px] px-3 text-[15px] hover:bg-accent')
      .on('click', message)
      .children(label)
  return h.div
    .key(`page-${ask.id}`)
    .attrs({ popover: 'manual', role: 'dialog', 'aria-label': ask.title })
    .class(
      'pointer-events-auto fixed inset-x-0 top-0 m-0 h-dvh max-h-none w-full max-w-none border-0 bg-black/25 p-0 text-foreground md:p-6',
    )
    .children(
      h.div
        .class(
          'flex size-full flex-col overflow-hidden bg-card md:rounded-[12px] md:shadow-[var(--shadow-popover)]',
        )
        .children(
          h.div
            .class(
              'relative flex shrink-0 items-center gap-1 border-b border-border px-1.5 pt-[calc(0.25rem+env(safe-area-inset-top))] pb-1 md:px-2 md:py-1.5',
            )
            .children(
              iconButton('Minimize', ChevronDownIcon, CardsMessage.Minimized(), 'md:hidden'),
              iconButton(
                'Back',
                ChevronLeftIcon,
                CardsMessage.Ordered({ to: 'back' }),
                'max-md:hidden',
              ),
              iconButton(
                'Reload',
                RotateCwIcon,
                CardsMessage.Ordered({ to: 'reload' }),
                'max-md:hidden',
              ),
              h.button
                .attrs({
                  type: 'button',
                  'aria-haspopup': 'menu',
                  'aria-expanded': state.menu ? 'true' : 'false',
                })
                .class(
                  cn(
                    'flex min-w-0 flex-1 flex-col rounded-[8px] py-0.5 md:hidden',
                    focusRingClassName,
                  ),
                )
                .on('click', CardsMessage.ToggledMenu())
                .children(
                  h.span.class('truncate text-[15px] leading-5 font-semibold').children(ask.title),
                  h.span.class('text-[12px] leading-4').children(address),
                ),
              h.div
                .class(
                  'mx-1 h-7 min-w-0 flex-1 rounded-[7px] bg-muted px-2 text-xs leading-7 max-md:hidden',
                )
                .children(address),
              state.error === null
                ? null
                : h.span
                    .attrs({ role: 'alert' })
                    .class('truncate text-xs text-destructive')
                    .children(state.error),
              h.button
                .attrs({ type: 'button' })
                .disabled(state.busy)
                .class(buttonClass({ variant: 'ghost', className: 'max-md:hidden' }))
                .on('click', dismiss)
                .children('Dismiss'),
              iconButton('Minimize', ChevronDownIcon, CardsMessage.Minimized(), 'max-md:hidden'),
              h.button
                .attrs({ type: 'button' })
                .disabled(state.busy)
                .class(buttonClass({ className: 'max-md:mr-1.5 max-md:h-9 max-md:rounded-full' }))
                .on('click', CardsMessage.Clicked({ id: ask.id, yes: true }))
                .children('Done'),
              state.menu
                ? h.div
                    .attrs({ role: 'menu' })
                    .class(
                      'absolute inset-x-0 top-full z-30 mx-auto mt-1 w-52 rounded-[16px] border border-border bg-card p-1.5 shadow-[var(--shadow-popover)] md:hidden',
                    )
                    .children(
                      row('Back', CardsMessage.Ordered({ to: 'back' })),
                      row('Reload', CardsMessage.Ordered({ to: 'reload' })),
                      row('Dismiss', dismiss),
                    )
                : null,
            ),
          h.div
            .class('relative flex min-h-0 flex-1 flex-col')
            .onMount(
              AttachScreen({ ask: ask.id, order: state.order }).pipe(Mount.map(mapScreenEvent)),
            ),
        ),
    )
}
