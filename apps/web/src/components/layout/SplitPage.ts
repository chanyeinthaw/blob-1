import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { ChevronRightIcon } from '~/components/icons'
import { cn } from '~/lib/utils'

import { focusRingClassName } from './Page'

export function SplitGroupLabel<M>(h: Html.H<M>, label: string) {
  return h.p
    .class(
      'mt-5 mb-1.5 px-3 text-[13px] font-medium text-muted-foreground md:mt-4 md:mb-1 md:px-2.5 md:text-[12px]',
    )
    .children(label)
}

export function SplitItem<M, R = never>(
  h: Html.H<M>,
  options: {
    readonly key: string
    readonly href: string
    readonly label: string
    readonly icon: View.Content<M, R>
    readonly isActive: boolean
    readonly trailing?: ReadonlyArray<View.Content<M, R>> | undefined
    readonly onClick?: M | undefined
    readonly hideChevron?: boolean | undefined
  },
) {
  const base = h.a
    .key(options.key)
    .attrs({
      href: options.href,
      'aria-current': options.isActive ? 'page' : undefined,
    })
    .class(
      cn(
        'flex h-14 items-center gap-4 px-4 text-[17px] transition-colors md:h-7 md:gap-2.5 md:rounded-[8px] md:px-2.5 md:text-[13px] md:font-medium',
        focusRingClassName,
        options.isActive
          ? 'text-foreground md:bg-nav-active'
          : 'text-foreground md:text-muted-foreground md:hover:bg-accent md:hover:text-foreground',
      ),
    )

  const interactive = options.onClick !== undefined ? base.on('click', options.onClick) : base

  return interactive.children(
    options.icon,
    h.span
      .class(
        'flex h-full min-w-0 flex-1 items-center gap-2 border-t border-border md:border-0 [:first-child>a>&]:border-t-0',
      )
      .children(
        h.span.class('min-w-0 flex-1 truncate').children(options.label),
        ...(options.trailing ?? []),
        options.hideChevron === true
          ? null
          : ChevronRightIcon(h, {
              className: 'size-4 shrink-0 text-muted-foreground/60 md:hidden',
              strokeWidth: 2.2,
            }),
      ),
  )
}
