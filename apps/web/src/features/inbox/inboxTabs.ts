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
  'scrollbar-hide flex shrink-0 items-center gap-0.5 overflow-x-auto px-3.5 pb-2 md:px-2.5 md:pb-1.5'

export function inboxTabClass(active: boolean): string {
  return cn(
    'inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full px-4 text-[17px] font-medium transition-colors md:h-7 md:rounded-[7px] md:px-2 md:text-xs',
    focusRingClassName,
    active
      ? 'bg-[#ededf0] text-foreground md:bg-nav-active'
      : 'text-muted-foreground hover:bg-accent hover:text-foreground',
  )
}

export function inboxTabCountClass(active: boolean): string {
  return cn(
    'text-[15px] tabular-nums md:text-[11px]',
    active ? 'text-foreground/75' : 'text-muted-foreground/70',
  )
}
