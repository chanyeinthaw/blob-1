import type { Html } from 'effect/ui/html'

import { cn } from '~/lib/utils'

/** Different widths, so the bars look like words. */
const WORDS = ['w-36', 'w-24', 'w-44', 'w-32', 'w-20']

const word = (index: number) => WORDS[index % WORDS.length]

function bar<M>(h: Html.H<M>, className: string | undefined) {
  return h.div.class(cn('h-[11px] shrink-0 rounded-full bg-secondary', className))
}

const range = (count: number) => Array.from({ length: count }, (_, index) => index)

/** What a page shows while it loads. It stays hidden for a moment, so a quick page never flashes. */
function wait<M>(h: Html.H<M>, className: string) {
  return h.div
    .attrs({ role: 'status', 'aria-label': 'Loading' })
    .class(cn('wait-a-moment', className))
}

/** Cards of settings, with a label and a control in each row. */
export function SettingsSkeleton<M>(h: Html.H<M>) {
  return wait(h, 'flex flex-col gap-7').children(
    [3, 4, 2].map((rows, card) =>
      h.div
        .key(String(card))
        .class('flex flex-col gap-3')
        .children(
          bar(h, 'w-[72px]'),
          h.div
            .class(
              'divide-y divide-border/70 rounded-[10px] border border-border bg-card shadow-[var(--shadow-card)]',
            )
            .children(
              range(rows).map(row =>
                h.div
                  .key(String(row))
                  .class('flex h-12 items-center justify-between gap-4 px-4')
                  .children(bar(h, word(card + row)), bar(h, 'h-[22px] w-28 rounded-[6px]')),
              ),
            ),
        ),
    ),
  )
}

/** The rows of a table as wide as the page. */
export function TableSkeleton<M>(h: Html.H<M>) {
  return wait(h, 'divide-y divide-border/70').children(
    range(6).map(row =>
      h.div
        .key(String(row))
        .class('flex h-12 items-center gap-6 md:h-11')
        .children(bar(h, cn('mr-auto', word(row))), bar(h, 'hidden w-20 sm:block'), bar(h, 'w-12')),
    ),
  )
}

/** Rows of a title and a shorter line. */
export function ListSkeleton<M>(h: Html.H<M>) {
  return wait(h, 'flex flex-col gap-[22px] px-4 py-4').children(
    range(6).map(row =>
      h.div
        .key(String(row))
        .class('flex flex-col gap-[9px]')
        .children(bar(h, word(row)), bar(h, cn('h-[9px]', row % 2 === 0 ? 'w-[92%]' : 'w-[74%]'))),
    ),
  )
}

/** Lines of text, for what opens inside a card. */
export function LinesSkeleton<M>(h: Html.H<M>) {
  return wait(h, 'flex flex-col gap-2.5 py-1').children(
    bar(h, 'h-[9px] w-4/5'),
    bar(h, 'h-[9px] w-11/12'),
    bar(h, 'h-[9px] w-1/2'),
  )
}

/** One block, for a chart. */
export function BlockSkeleton<M>(h: Html.H<M>) {
  return wait(h, 'h-[180px] rounded-lg bg-secondary')
}

/** The last messages of a conversation. */
export function ChatSkeleton<M>(h: Html.H<M>) {
  return wait(
    h,
    'mx-auto flex min-h-0 w-full max-w-[672px] flex-1 flex-col justify-end gap-6 overflow-hidden px-4 pb-6',
  ).children(
    ['w-1/3', 'w-1/2'].map(width =>
      h.div
        .key(width)
        .class('flex flex-col gap-6')
        .children(
          h.div.class(cn('h-9 self-end rounded-[14px] bg-secondary', width)),
          h.div
            .class('flex flex-col gap-2.5')
            .children(bar(h, 'w-[86%]'), bar(h, 'w-[94%]'), bar(h, 'w-1/2')),
        ),
    ),
  )
}

/** The calendar's days and, on a computer, what is scheduled beside them. */
export function SchedulesSkeleton<M>(h: Html.H<M>) {
  return wait(h, 'flex min-h-0 flex-1').children(
    h.div
      .class('grid min-w-0 flex-1 grid-cols-4 gap-3 p-5 md:grid-cols-7')
      .children(range(28).map(day => h.div.key(String(day)).class('rounded-lg bg-muted'))),
    h.div
      .class('hidden w-[320px] shrink-0 flex-col gap-[22px] border-l border-border/70 p-4 md:flex')
      .children(range(6).map(row => bar(h, word(row)))),
  )
}
