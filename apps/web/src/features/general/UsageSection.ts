import { CpuIcon } from '~/components/icons'
import { type UsageKind, UsageSummary } from '@blob-1/contracts'
import { Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { EmptyState, PageError, Section } from '~/components/layout/Page'
import { BlockSkeleton } from '~/components/layout/Skeleton'
import { InvalidateQueries, UsageQuery, queryErrorMessage, queryValue } from '~/lib/queries'
import { cn } from '~/lib/utils'

const RangeDays = Schema.Literals([1, 7, 30])
type RangeDays = typeof RangeDays.Type

const RANGES: ReadonlyArray<{ readonly days: RangeDays; readonly label: string }> = [
  { days: 1, label: '24h' },
  { days: 7, label: '7d' },
  { days: 30, label: '30d' },
]

const KIND_LABELS = {
  chat: 'Chat',
  task: 'Task',
  utility: 'Utility',
  compaction: 'Compaction',
} satisfies Record<UsageKind, string>

function formatCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (n >= 10_000) return `${Math.round(n / 1_000)}k`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}k`
  return String(n)
}

function cacheRate(input: number, cached: number): string {
  if (input <= 0) return '—'
  return `${Math.round((cached / input) * 100)}%`
}

const UsageMessage = UiSchema.TaggedEnum({
  SelectedDays: { days: RangeDays },
  RefreshRequested: {},
})

export const UsageSection = Html.component({
  name: 'UsageSection',
  model: Schema.Struct({
    days: RangeDays,
  }),
  message: UsageMessage,
  queries: {
    usage: {
      query: UsageQuery,
      args: ({ model }) => ({ days: model.days }),
    },
  },
}).make({
  init: () => ({ days: 7 }),
  update: {
    SelectedDays: (_, { days }) => ({ days }),
    RefreshRequested: $ => $.run(InvalidateQueries.make({ keys: ['usage'] }).pipe(Command.asNoop)),
  },
  view: (h, model) => {
    const usage = h.queries.usage
    const usageData = queryValue(usage)
    const body =
      usageData !== undefined
        ? renderUsageBody(h, usageData)
        : AsyncResult.isFailure(usage)
          ? PageError(
              h,
              queryErrorMessage(usage, 'Failed to load usage'),
              UsageMessage.RefreshRequested(),
            )
          : BlockSkeleton(h)

    return Section(
      h,
      'Usage',
      h.div
        .class('rounded-[10px] border border-border bg-card p-5 shadow-[var(--shadow-card)]')
        .children(body),
      {
        action: h.div
          .attrs({ role: 'group', 'aria-label': 'Usage range' })
          .class(
            'inline-flex h-9 items-center gap-0.5 rounded-[9px] bg-secondary p-0.5 md:h-7 md:rounded-[8px]',
          )
          .children(
            RANGES.map(range => {
              const active = model.days === range.days
              return h.button
                .key(String(range.days))
                .attrs({
                  type: 'button',
                  'aria-pressed': active ? 'true' : 'false',
                })
                .class(
                  cn(
                    'h-full rounded-[7px] px-3 text-[14px] font-medium transition-colors md:rounded-[6px] md:px-2.5 md:text-xs',
                    active
                      ? 'bg-card text-foreground shadow-[var(--shadow-card)]'
                      : 'text-muted-foreground hover:text-foreground',
                  ),
                )
                .on('click', UsageMessage.SelectedDays({ days: range.days }))
                .children(range.label)
            }),
          ),
      },
    )
  },
})

function renderStat<M>(h: Html.H<M>, label: string, value: string) {
  return h.div
    .class('min-w-0')
    .children(
      h.div.class('text-xs text-muted-foreground').children(label),
      h.div.class('mt-1 text-[18px] font-medium tracking-[-0.01em] tabular-nums').children(value),
    )
}

function renderBreakdownRow<M>(
  h: Html.H<M>,
  opts: {
    readonly key: string
    readonly label: string
    readonly sublabel?: string
    readonly calls: number
    readonly inputTokens: number
    readonly cachedTokens: number
    readonly outputTokens: number
    readonly maxTokens: number
  },
) {
  const total = opts.inputTokens + opts.outputTokens
  const widthPct = opts.maxTokens > 0 ? Math.max(2, Math.round((total / opts.maxTokens) * 100)) : 0
  return h.div
    .key(opts.key)
    .class('space-y-1.5')
    .children(
      h.div
        .class('flex items-baseline justify-between gap-3 text-sm')
        .children(
          h.div
            .class('min-w-0 truncate')
            .children(
              h.span.class('font-medium text-foreground').children(opts.label),
              opts.sublabel
                ? h.span.class('ml-1.5 text-xs text-muted-foreground').children(opts.sublabel)
                : null,
            ),
          h.div
            .class('shrink-0 font-mono text-xs text-muted-foreground tabular-nums')
            .children(
              h.span.children(`${formatCompact(opts.inputTokens)} in`),
              h.span.class('mx-1.5 text-border').children('·'),
              h.span.children(`${formatCompact(opts.outputTokens)} out`),
              h.span.class('mx-1.5 text-border').children('·'),
              h.span.children(`${cacheRate(opts.inputTokens, opts.cachedTokens)} cached`),
              h.span.class('mx-1.5 text-border').children('·'),
              h.span.children(String(opts.calls)),
            ),
        ),
      h.div
        .class('h-1.5 overflow-hidden rounded-full bg-muted')
        .children(
          h.div
            .class('h-full rounded-full bg-foreground/75 transition-[width]')
            .style({ width: `${widthPct}%` }),
        ),
    )
}

function renderUsageBody(h: Html.H<typeof UsageMessage.Type>, data: UsageSummary) {
  const { totals, byKind, byModel } = data
  if (totals.calls === 0) {
    return EmptyState(h, { icon: CpuIcon, text: 'No model calls in this window' })
  }

  const maxKind = Math.max(...byKind.map(b => b.inputTokens + b.outputTokens), 0)
  const maxModel = Math.max(...byModel.map(b => b.inputTokens + b.outputTokens), 0)

  return h.div.class('space-y-5').children(
    h.div
      .class('grid grid-cols-2 gap-4 sm:grid-cols-4')
      .children(
        renderStat(h, 'Calls', formatCompact(totals.calls)),
        renderStat(h, 'Input', formatCompact(totals.inputTokens)),
        renderStat(h, 'Output', formatCompact(totals.outputTokens)),
        renderStat(h, 'Cached', cacheRate(totals.inputTokens, totals.cachedTokens)),
      ),
    byKind.length > 0
      ? h.div.class('space-y-2.5 border-t border-border pt-4').children(
          h.div.class('text-xs font-medium text-muted-foreground').children('By role'),
          h.div.class('space-y-2.5').children(
            byKind.map(bucket =>
              renderBreakdownRow(h, {
                key: bucket.kind,
                label: KIND_LABELS[bucket.kind],
                calls: bucket.calls,
                inputTokens: bucket.inputTokens,
                cachedTokens: bucket.cachedTokens,
                outputTokens: bucket.outputTokens,
                maxTokens: maxKind,
              }),
            ),
          ),
        )
      : null,
    byModel.length > 0
      ? h.div.class('space-y-2.5 border-t border-border pt-4').children(
          h.div.class('text-xs font-medium text-muted-foreground').children('By model'),
          h.div.class('space-y-2.5').children(
            byModel.map(bucket =>
              renderBreakdownRow(h, {
                key: `${bucket.provider}/${bucket.model}`,
                label: bucket.model,
                sublabel: bucket.provider,
                calls: bucket.calls,
                inputTokens: bucket.inputTokens,
                cachedTokens: bucket.cachedTokens,
                outputTokens: bucket.outputTokens,
                maxTokens: maxModel,
              }),
            ),
          ),
        )
      : null,
  )
}
