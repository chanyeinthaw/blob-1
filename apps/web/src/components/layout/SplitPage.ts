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
        'flex min-h-[44px] items-center gap-3 rounded-[10px] px-3 py-2 text-[16px] font-medium transition-colors md:h-7 md:min-h-0 md:gap-2.5 md:rounded-[8px] md:px-2.5 md:py-0 md:text-[13px]',
        focusRingClassName,
        options.isActive
          ? 'bg-nav-active text-foreground'
          : 'text-muted-foreground hover:bg-accent hover:text-foreground',
      ),
    )

  const interactive = options.onClick !== undefined ? base.on('click', options.onClick) : base

  return interactive.children(
    options.icon,
    h.span.class('min-w-0 flex-1 truncate').children(options.label),
    ...(options.trailing ?? []),
    options.hideChevron === true
      ? null
      : ChevronRightIcon(h, {
          className: 'size-3.5 shrink-0 text-muted-foreground md:hidden',
          strokeWidth: 1.75,
        }),
  )
}
