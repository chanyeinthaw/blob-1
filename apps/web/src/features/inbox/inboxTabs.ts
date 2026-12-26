import { focusRingClassName } from '~/components/layout/Page'
import { cn } from '~/lib/utils'
import type { InboxFilter } from '~/routes'

export const filterOptions: ReadonlyArray<{ readonly id: InboxFilter; readonly label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'notify', label: 'Notifications' },
  { id: 'thread', label: 'Threads' },
]

/** The Inbox's tabs, which its Discord page repeats. */
export const inboxTabsClassName =
  'flex shrink-0 items-center gap-0.5 border-b border-border/60 px-3 pt-2 pb-2.5 md:border-b-0 md:px-2.5 md:pt-0 md:pb-1.5'

export function inboxTabClass(active: boolean): string {
  return cn(
    'inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-[13px] font-medium transition-colors md:h-7 md:rounded-[7px] md:px-2 md:text-xs',
    focusRingClassName,
    active
      ? 'bg-nav-active text-foreground'
      : 'text-muted-foreground hover:bg-accent hover:text-foreground',
  )
}

export function inboxTabCountClass(active: boolean): string {
  return cn('text-[11px] tabular-nums', active ? 'text-foreground/75' : 'text-muted-foreground/70')
}
