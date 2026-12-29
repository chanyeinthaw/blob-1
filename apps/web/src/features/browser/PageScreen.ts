import { Effect, Queue, Schema, Stream } from 'effect'
import { Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ChevronDownIcon, ChevronLeftIcon, LockIcon, RotateCwIcon } from '~/components/icons'
import { buttonClass } from '~/components/ui/styles'

import { openScreen, type ScreenEvent } from './screen'

const Direction = Schema.Literals(['back', 'reload'])
const Order = Schema.Struct({ to: Direction, seq: Schema.Int })

const ScreenMessage = UiSchema.TaggedEnum({
  Ordered: { to: Direction },
  Moved: { host: Schema.String },
  Ended: {},
  Minimized: {},
  Answered: { yes: Schema.Boolean },
})

export const ScreenEvents = UiSchema.TaggedEnum({
  Ended: {},
  Minimized: {},
  Answered: { yes: Schema.Boolean },
})

/** What happens on the page is the page's, so the app behind it must not hear of it. */
const keep = (event: Event) => event.stopPropagation()

/** Shows a page in the element, over everything else and only as high as a phone's keyboard leaves. */
const AttachScreen = Mount.makeStream(
  'AttachScreen',
  {
    args: {
      ask: Schema.String,
      title: Schema.String,
      host: Schema.String,
      isKept: Schema.Boolean,
      order: Schema.NullOr(Order),
    },
  },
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
            return openScreen(node, initial, event => Queue.offerUnsafe(queue, event))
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

function ofScreen(event: ScreenEvent): typeof ScreenMessage.Type {
  switch (event._tag) {
    case 'Moved':
      return ScreenMessage.Moved({ host: event.host })
    case 'Ended':
      return ScreenMessage.Ended()
    case 'Minimized':
      return ScreenMessage.Minimized()
    case 'Answered':
      return ScreenMessage.Answered({ yes: event.yes })
  }
}

/**
 * A page of the server's browser, over everything else. One that `isKept` stays open there, so the owner can only
 * close it here.
 */
export const PageScreen = Html.component({
  name: 'PageScreen',
  props: Schema.Struct({
    id: Schema.String,
    title: Schema.String,
    host: Schema.String,
    isKept: Schema.Boolean,
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({ host: Schema.String, order: Schema.NullOr(Order) }),
  message: ScreenMessage,
  events: ScreenEvents,
}).make({
  init: () => ({ host: '', order: null }),
  update: {
    Ordered: ($, { to }) => $.evolve({ order: { to, seq: ($.model.order?.seq ?? 0) + 1 } }),
    Moved: ($, { host }) => $.evolve({ host }),
    Ended: $ => $.emit(ScreenEvents.Ended()),
    Minimized: $ => $.emit(ScreenEvents.Minimized()),
    Answered: ($, { yes }) => $.emit(ScreenEvents.Answered({ yes })),
  },
  view: (h, model) => {
    const { id, title, isKept, busy, error } = h.props
    const iconButton = (
      label: string,
      icon: typeof ChevronLeftIcon,
      message: typeof ScreenMessage.Type,
    ) =>
      h.button
        .attrs({ type: 'button', 'aria-label': label })
        .class(buttonClass({ variant: 'ghost', size: 'icon' }))
        .on('click', message)
        .children(icon(h, { className: 'size-5 md:size-4' }))
    const address = h.span
      .class('flex min-w-0 items-center justify-center gap-1 text-muted-foreground')
      .children(
        LockIcon(h, { className: 'size-2.5 shrink-0' }),
        h.span.class('truncate').children(model.host || h.props.host),
      )
    return h.div
      .attrs({ popover: 'manual', role: 'dialog', 'aria-label': title })
      .class(
        'pointer-events-auto fixed inset-x-0 top-0 m-0 h-dvh max-h-none w-full max-w-none border-0 bg-black/25 p-0 text-foreground md:p-6',
      )
      .children(
        h.div
          .class(
            'relative flex size-full flex-col overflow-hidden bg-card pointer-coarse:pt-[env(safe-area-inset-top)] md:rounded-[12px] md:shadow-[var(--shadow-popover)]',
          )
          .children(
            h.div
              .class(
                // A phone has a bar of its own, over the page.
                'flex shrink-0 items-center gap-1 border-b border-border px-2 py-1.5 pointer-coarse:hidden',
              )
              .children(
                iconButton('Back', ChevronLeftIcon, ScreenMessage.Ordered({ to: 'back' })),
                iconButton('Reload', RotateCwIcon, ScreenMessage.Ordered({ to: 'reload' })),
                h.div
                  .class('mx-1 h-7 min-w-0 flex-1 rounded-[7px] bg-muted px-2 text-xs leading-7')
                  .children(address),
                error === null
                  ? null
                  : h.span
                      .attrs({ role: 'alert' })
                      .class('truncate text-xs text-destructive')
                      .children(error),
                isKept
                  ? null
                  : h.button
                      .attrs({ type: 'button' })
                      .disabled(busy)
                      .class(buttonClass({ variant: 'ghost' }))
                      .on('click', ScreenMessage.Answered({ yes: false }))
                      .children('Dismiss'),
                isKept ? null : iconButton('Minimize', ChevronDownIcon, ScreenMessage.Minimized()),
                h.button
                  .attrs({ type: 'button' })
                  .disabled(busy)
                  .class(buttonClass(isKept ? { variant: 'outline' } : {}))
                  .on('click', ScreenMessage.Answered({ yes: true }))
                  .children(isKept ? 'Close' : 'Done'),
              ),
            error === null
              ? null
              : h.p
                  .attrs({ role: 'alert' })
                  .class('px-4 py-2 text-center text-[13px] text-destructive pointer-fine:hidden')
                  .children(error),
            h.div.class('relative flex min-h-0 flex-1 flex-col').onMount(
              AttachScreen({
                ask: id,
                title,
                host: h.props.host,
                isKept,
                order: model.order,
              }).pipe(Mount.map(ofScreen)),
            ),
          ),
      )
  },
})
