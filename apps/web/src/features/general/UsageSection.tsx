import type { UsageKind, UsageSummary } from '@blob-1/contracts'
import { useAtomRefresh, useAtomValue } from '@effect/atom-react'
import { useState } from 'react'

import { EmptyLine, PageError, Section } from '~/components/layout/Page'
import { ToggleGroup, ToggleGroupItem } from '~/components/ui/toggle-group'
import { matchCached, useChangeRefresh } from '~/lib/useBackgroundRefresh'
import { cn } from '~/lib/utils'

import { usageAtomFor } from './generalState'

type RangeDays = 1 | 7 | 30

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

interface StatProps {
  readonly label: string
  readonly value: string
}

function Stat(props: StatProps) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-muted-foreground">{props.label}</div>
      <div className="mt-1 text-[18px] font-medium tracking-[-0.01em] tabular-nums">
        {props.value}
      </div>
    </div>
  )
}

interface BreakdownRowProps {
  readonly label: string
  readonly sublabel?: string
  readonly calls: number
  readonly inputTokens: number
  readonly cachedTokens: number
  readonly outputTokens: number
  readonly maxTokens: number
}

function BreakdownRow(props: BreakdownRowProps) {
  const total = props.inputTokens + props.outputTokens
  const widthPct =
    props.maxTokens > 0 ? Math.max(2, Math.round((total / props.maxTokens) * 100)) : 0
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <div className="min-w-0 truncate">
          <span className="font-medium text-foreground">{props.label}</span>
          {props.sublabel ? (
            <span className="ml-1.5 text-xs text-muted-foreground">{props.sublabel}</span>
          ) : null}
        </div>
        <div className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
          <span>{formatCompact(props.inputTokens)} in</span>
          <span className="mx-1.5 text-border">·</span>
          <span>{formatCompact(props.outputTokens)} out</span>
          <span className="mx-1.5 text-border">·</span>
          <span>{cacheRate(props.inputTokens, props.cachedTokens)} cached</span>
          <span className="mx-1.5 text-border">·</span>
          <span>{props.calls}</span>
        </div>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div
          className="h-full rounded-full bg-foreground/75 transition-[width]"
          style={{ width: `${widthPct}%` }}
        />
      </div>
    </div>
  )
}

interface UsageBodyProps {
  readonly data: UsageSummary
}

function UsageBody(props: UsageBodyProps) {
  const { totals, byKind, byModel } = props.data
  if (totals.calls === 0) {
    return <EmptyLine>No model calls in this window.</EmptyLine>
  }

  const maxKind = Math.max(...byKind.map(b => b.inputTokens + b.outputTokens), 0)
  const maxModel = Math.max(...byModel.map(b => b.inputTokens + b.outputTokens), 0)

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Stat label="Calls" value={formatCompact(totals.calls)} />
        <Stat label="Input" value={formatCompact(totals.inputTokens)} />
        <Stat label="Output" value={formatCompact(totals.outputTokens)} />
        <Stat label="Cached" value={cacheRate(totals.inputTokens, totals.cachedTokens)} />
      </div>

      {byKind.length > 0 ? (
        <div className="space-y-2.5 border-t border-border pt-4">
          <div className="text-xs font-medium text-muted-foreground">By role</div>
          <div className="space-y-2.5">
            {byKind.map(bucket => (
              <BreakdownRow
                key={bucket.kind}
                label={KIND_LABELS[bucket.kind]}
                calls={bucket.calls}
                inputTokens={bucket.inputTokens}
                cachedTokens={bucket.cachedTokens}
                outputTokens={bucket.outputTokens}
                maxTokens={maxKind}
              />
            ))}
          </div>
        </div>
      ) : null}

      {byModel.length > 0 ? (
        <div className="space-y-2.5 border-t border-border pt-4">
          <div className="text-xs font-medium text-muted-foreground">By model</div>
          <div className="space-y-2.5">
            {byModel.map(bucket => (
              <BreakdownRow
                key={`${bucket.provider}/${bucket.model}`}
                label={bucket.model}
                sublabel={bucket.provider}
                calls={bucket.calls}
                inputTokens={bucket.inputTokens}
                cachedTokens={bucket.cachedTokens}
                outputTokens={bucket.outputTokens}
                maxTokens={maxModel}
              />
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}

interface UsageCardProps {
  readonly days: RangeDays
}

function UsageCardContent(props: UsageCardProps) {
  const atom = usageAtomFor(props.days)
  const result = useAtomValue(atom)
  const refresh = useAtomRefresh(atom)
  useChangeRefresh('usage', refresh)

  return matchCached(result, {
    onInitial: () => <EmptyLine>Loading…</EmptyLine>,
    onFailure: failure => <PageError cause={failure.cause} onRetry={refresh} />,
    onSuccess: value => <UsageBody data={value} />,
  })
}

function UsageCard(props: UsageCardProps) {
  return (
    <div className="rounded-[10px] border border-border bg-card p-5 shadow-[var(--shadow-card)]">
      <UsageCardContent days={props.days} />
    </div>
  )
}

const toggleItemClassName =
  'h-full rounded-[7px] px-3 text-[14px] font-medium text-muted-foreground hover:bg-transparent hover:text-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-[var(--shadow-card)] md:rounded-[6px] md:px-2.5 md:text-xs'

export function UsageSection() {
  const [days, setDays] = useState<RangeDays>(7)

  return (
    <Section
      title="Usage"
      action={
        <ToggleGroup
          aria-label="Usage range"
          spacing={1}
          value={[String(days)]}
          onValueChange={values => {
            const next = Number(values[0])
            if (next === 1 || next === 7 || next === 30) setDays(next)
          }}
          className="h-9 rounded-[9px] bg-secondary p-0.5 md:h-7 md:rounded-[8px]"
        >
          {RANGES.map(range => (
            <ToggleGroupItem
              key={range.days}
              value={String(range.days)}
              className={cn(toggleItemClassName)}
            >
              {range.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      }
    >
      <UsageCard days={days} />
    </Section>
  )
}
