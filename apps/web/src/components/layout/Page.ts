import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { BlobTile } from '~/components/BlobMark'
import type { IconRenderer } from '~/components/icons'
import { PanelNavigation } from '~/components/layout/PanelToolbar'
import { buttonClass } from '~/components/ui/styles'
import { isConnectionError } from '~/lib/runtime'
import { cn } from '~/lib/utils'

export const focusRingClassName =
  'outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring/40'

export const panelClassName = 'flex min-w-0 min-h-0 flex-1 bg-background'

export const scrollClassName =
  'min-w-0 flex-1 px-4 pb-[max(2.5rem,env(safe-area-inset-bottom))] flex min-h-0 flex-col overflow-y-auto pt-4 md:pb-10 md:px-8 md:pt-5'

/** A card of settings. A phone's are rounder, like the iPhone app's. */
export const cardClassName =
  'rounded-[26px] border border-black/[0.08] bg-card md:rounded-[10px] md:border-border md:shadow-[var(--shadow-card)]'

/** A table's rows, which are in a card on a phone. */
export const rowsClassName =
  'flex flex-col divide-y max-md:overflow-hidden max-md:rounded-[26px] max-md:border max-md:border-black/[0.08] max-md:bg-card'

/** One of those rows. */
export const rowClassName =
  'min-h-14 px-4 py-2.5 md:-mx-2 md:min-h-11 md:rounded-[6px] md:px-2 md:py-1.5'

export type ColumnWidth = 'form' | 'wide' | 'full'

export const columnClassName = {
  form: 'max-w-[640px]',
  wide: 'max-w-[1040px]',
  full: 'max-w-none',
} satisfies Record<ColumnWidth, string>

export const tableRowHoverClassName = 'transition-colors hover:bg-muted/70'

/**
 * The title strip above a page's card, as the Mac app draws it in full screen: the page's name at
 * the card's edge, its actions at the right. A phone shows it as a header unless `mobile` is off.
 */
export function TitleStrip<M, R = never>(
  h: Html.H<M>,
  title: string,
  actions?: ReadonlyArray<View.Content<M, R>> | undefined,
  options?: { readonly mobile?: boolean | undefined; readonly className?: string | undefined },
) {
  const mobile = options?.mobile ?? true
  return h.header
    .class(
      cn(
        '@container/bar h-[52px] shrink-0 items-center gap-2 border-b border-border/70 bg-background px-4 md:flex md:h-[38px] md:border-0 md:bg-transparent md:px-0',
        mobile ? 'flex' : 'hidden',
        options?.className,
      ),
    )
    .children(
      // A button pads its word by this much, so a plain title starts level with one.
      h.h1
        .class('mr-auto shrink-0 truncate text-[17px] font-semibold md:pl-[9px] md:text-[13px]')
        .children(title),
      ...(actions ?? []),
    )
}

/** A page's card under its title strip. */
export function Framed<M, R = never>(
  h: Html.H<M>,
  header: View.Content<M, R> | null,
  body: View.Content<M, R>,
) {
  return h.div
    .class('@container/calendar flex min-h-0 min-w-0 flex-1 flex-col md:mr-2 md:mb-2')
    .children(
      header,
      h.div
        .class('linear-canvas flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden')
        .children(body),
    )
}

export function Page<M, R = never>(
  h: Html.H<M>,
  options: {
    readonly title: string
    readonly width?: ColumnWidth | undefined
    readonly hideHeader?: boolean | undefined
    readonly actions?: View.Content<M, R> | undefined
  },
  children?: View.Content<M, R> | undefined,
) {
  const width = options.width ?? 'form'
  const hasActions = options.actions !== undefined
  const title = h.h1
    .class('mr-auto hidden shrink-0 truncate text-[13px] font-semibold md:block md:pl-[9px]')
    .children(options.title)
  const header =
    options.hideHeader === true
      ? null
      : hasActions
        ? // A phone has them as round buttons in the header over the page.
          PanelNavigation(
            h,
            h.div
              .class('contents')
              .children(
                title,
                h.div
                  .class('phone-actions min-w-0 flex-1 items-center justify-end gap-1.5 md:flex')
                  .children(options.actions),
              ),
          )
        : h.header.class('hidden h-[38px] shrink-0 items-center md:flex').children(title)
  return Framed(
    h,
    header,
    h.div
      .class(cn(scrollClassName, hasActions && 'pt-3', width === 'full' && 'px-4 pt-2 md:px-6'))
      .children(
        h.div
          .class(cn('mx-auto flex w-full flex-col md:flex-1', columnClassName[width]))
          .children(children ?? null),
      ),
  )
}

export function Section<M, R = never>(
  h: Html.H<M>,
  title: string,
  children: View.Content<M, R>,
  options?: {
    readonly action?: View.Content<M, R> | undefined
    readonly className?: string | undefined
  },
) {
  return h.section
    .class(cn('mt-7 first:mt-0', options?.className))
    .children(
      h.div
        .class('mb-3 flex items-center justify-between gap-2 md:mb-2.5')
        .children(
          h.h2
            .class(
              'flex items-center gap-1.5 text-[17px] font-semibold text-muted-foreground max-md:px-4 md:text-[13px] md:font-medium md:text-secondary-foreground',
            )
            .children(title),
          options?.action ?? null,
        ),
      children,
    )
}

export function FieldRow<M, R = never>(
  h: Html.H<M>,
  options: {
    readonly id?: string | undefined
    readonly labelId?: string | undefined
    readonly label: string
  },
  children: View.Content<M, R>,
) {
  return h.div
    .class('grid gap-2 py-2.5 md:grid-cols-[112px_minmax(0,1fr)] md:items-start md:gap-4 md:py-1.5')
    .children(
      h.div.class('flex min-w-0 items-center gap-1.5 md:pt-1.5').children(
        options.id !== undefined
          ? h.label
              .attrs({ for: options.id })
              .class('text-[15px] font-medium text-muted-foreground md:text-[13px]')
              .children(options.label)
          : h.span
              .attrs(options.labelId !== undefined ? { id: options.labelId } : {})
              .class('text-[15px] font-medium text-muted-foreground md:text-[13px]')
              .children(options.label),
      ),
      h.div.class('min-w-0').children(children),
    )
}

export function FieldError<M>(h: Html.H<M>, message: string, id?: string) {
  return h.p
    .attrs({ role: 'alert', id })
    .class('mt-1.5 text-[14px] text-destructive md:text-xs')
    .children(message)
}

export function EmptyLine<M>(h: Html.H<M>, text: string) {
  return h.p.class('py-2 text-[15px] text-muted-foreground md:text-[13px]').children(text)
}

/** What a page or a list shows when it has nothing: a glyph in soft circles, and what to do. */
export function EmptyState<M, R = never>(
  h: Html.H<M>,
  options: {
    readonly icon: IconRenderer
    readonly text: string
    readonly action?: View.Content<M, R> | undefined
    readonly className?: string | undefined
  },
) {
  return h.div
    .class(
      cn('flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12', options.className),
    )
    .children(
      h.div
        .class('grid size-[72px] place-items-center rounded-full bg-primary/[0.07]')
        .children(
          h.div
            .class('grid size-12 place-items-center rounded-full bg-primary/[0.13]')
            .children(options.icon(h, { className: 'size-[22px] text-primary' })),
        ),
      h.p
        .class('text-center text-[15px] font-medium text-muted-foreground md:text-[13px]')
        .children(options.text),
      options.action ?? null,
    )
}

export function ConnectingState<M>(h: Html.H<M>, label = 'Connecting…') {
  return h.div
    .attrs({ role: 'status', 'aria-live': 'polite' })
    .class('flex flex-1 items-center justify-center px-6 py-12')
    .children(
      h.div
        .class(
          'flex items-center gap-2.5 rounded-full border border-border bg-card px-4 py-2 shadow-[var(--shadow-card)]',
        )
        .children(
          BlobTile(h, 'size-5 rounded-[5px]'),
          h.span.class('text-[13px] font-medium text-foreground').children(label),
        ),
    )
}

export function ReconnectingBanner<M>(h: Html.H<M>) {
  return h.div
    .attrs({ role: 'status', 'aria-live': 'polite' })
    .class('pointer-events-none absolute inset-x-0 top-3 z-30 flex justify-center px-4')
    .children(
      h.div
        .class(
          'pointer-events-auto flex items-center gap-2 rounded-full border border-border bg-card/95 px-3 py-1.5 text-[12px] font-medium text-muted-foreground shadow-[var(--shadow-popover)] backdrop-blur-sm',
        )
        .children(
          h.span
            .attrs({ 'aria-hidden': 'true' })
            .class('size-2 shrink-0 rounded-full bg-primary/70'),
          'Reconnecting…',
        ),
    )
}

export function PageError<M>(h: Html.H<M>, message: string, onRetry: M) {
  if (isConnectionError(message)) {
    return ConnectingState(h)
  }
  return h.div.class('flex flex-col items-start gap-3 py-2').children(
    h.p
      .attrs({ role: 'alert' })
      .class('break-words text-sm text-destructive [overflow-wrap:anywhere]')
      .children(message),
    h.button
      .attrs({ type: 'button' })
      .class(buttonClass({ variant: 'outline' }))
      .on('click', onRetry)
      .children('Try again'),
  )
}
