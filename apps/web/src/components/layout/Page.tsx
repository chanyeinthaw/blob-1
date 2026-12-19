import type { ApiError } from '@blob-1/client/api'
import { Cause, Option } from 'effect'
import { useContext, type ReactNode } from 'react'

import { Button } from '~/components/ui/button'
import { ToolbarTarget, PanelToolbar } from './PanelToolbar'
import { cn } from '~/lib/utils'

export const focusRingClassName =
  'outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring/40'

export const panelClassName = 'flex min-w-0 min-h-0 flex-1 bg-background'

export const scrollClassName =
  'min-w-0 flex-1 px-4 pb-[max(2.5rem,env(safe-area-inset-bottom))] flex min-h-0 flex-col overflow-y-auto pt-4 md:pb-10 md:px-8 md:pt-5'

/** Content column widths: forms by default, `wide` for lists, `full` for dense lists. */
export type ColumnWidth = 'form' | 'wide' | 'full'

export const columnClassName = {
  form: 'max-w-[640px]',
  wide: 'max-w-[1040px]',
  full: 'max-w-none',
} satisfies Record<ColumnWidth, string>

/** Shared hover affordance for catalog-table rows, matching `SplitItem`'s hover. */
export const tableRowHoverClassName = 'transition-colors hover:bg-muted/70'

interface PageProps {
  readonly title: string
  readonly actions?: ReactNode
  readonly width?: ColumnWidth
  readonly children: ReactNode
}

export function Page(props: PageProps) {
  const scope = useContext(ToolbarTarget)
  const columnWidth = columnClassName[props.width ?? 'form']
  return (
    <div className={cn(panelClassName, 'flex-col bg-transparent')}>
      {scope ? (
        <PanelToolbar>{props.actions}</PanelToolbar>
      ) : (
        <div className="flex shrink-0 flex-wrap items-center gap-2 px-5 pt-5 pb-3 md:px-8">
          <h1 className="mr-auto text-[24px] leading-8 font-medium tracking-[-0.01em] text-foreground">
            {props.title}
          </h1>
          {props.actions}
        </div>
      )}
      <div
        className={cn(
          scrollClassName,
          props.actions && 'pt-3',
          props.width === 'full' && 'px-4 pt-2 md:px-6',
        )}
      >
        <div className={cn('mx-auto flex w-full flex-col md:flex-1', columnWidth)}>
          {props.children}
        </div>
      </div>
    </div>
  )
}

interface SectionProps {
  readonly title: string
  /** Rendered right after the title, e.g. a help tooltip. */
  readonly titleExtra?: ReactNode
  readonly action?: ReactNode
  readonly className?: string
  readonly children: ReactNode
}

export function Section(props: SectionProps) {
  return (
    <section className={cn('mt-7 first:mt-0', props.className)}>
      <div className="mb-3 flex items-center justify-between gap-2 md:mb-2.5">
        <h2 className="flex items-center gap-1.5 text-[15px] font-semibold text-secondary-foreground md:text-[13px] md:font-medium">
          {props.title}
          {props.titleExtra}
        </h2>
        {props.action}
      </div>
      {props.children}
    </section>
  )
}

type FieldRowProps = (
  | { readonly id: string; readonly labelId?: undefined }
  | { readonly id?: undefined; readonly labelId: string }
) & {
  readonly label: string
  /** Rendered right after the label, e.g. a help tooltip. Kept out of the
   *  labelled element so `aria-labelledby` stays clean. */
  readonly labelExtra?: ReactNode
  readonly children: ReactNode
}

/** A label beside its control on desktop, above it on mobile. */
export function FieldRow(props: FieldRowProps) {
  return (
    <div className="grid gap-2 py-2.5 md:grid-cols-[112px_minmax(0,1fr)] md:items-start md:gap-4 md:py-1.5">
      <div className="flex min-w-0 items-center gap-1.5 md:pt-1.5">
        {props.id !== undefined ? (
          <label
            htmlFor={props.id}
            className="text-[15px] font-medium text-muted-foreground md:text-[13px]"
          >
            {props.label}
          </label>
        ) : (
          <span
            id={props.labelId}
            className="text-[15px] font-medium text-muted-foreground md:text-[13px]"
          >
            {props.label}
          </span>
        )}
        {props.labelExtra}
      </div>
      <div className="min-w-0">{props.children}</div>
    </div>
  )
}

interface FieldErrorProps {
  readonly id?: string
  readonly children: ReactNode
}

export function FieldError(props: FieldErrorProps) {
  return (
    <p id={props.id} role="alert" className="mt-1.5 text-[14px] text-destructive md:text-xs">
      {props.children}
    </p>
  )
}

interface EmptyLineProps {
  readonly children: ReactNode
}

export function EmptyLine(props: EmptyLineProps) {
  return <p className="py-2 text-[15px] text-muted-foreground md:text-[13px]">{props.children}</p>
}

interface EmptyProps {
  readonly children: ReactNode
}

/** A page-level empty state, centered in the remaining space of the panel. */
export function Empty(props: EmptyProps) {
  return (
    <div className="flex flex-1 items-center justify-center py-12">
      <p className="text-[15px] text-muted-foreground md:text-[13px]">{props.children}</p>
    </div>
  )
}

export function pageErrorMessage(cause: Cause.Cause<ApiError>): string {
  return Option.match(Cause.findErrorOption(cause), {
    onNone: () => 'Something went wrong. Try again.',
    onSome: error => error.message,
  })
}

interface PageErrorProps {
  readonly cause: Cause.Cause<ApiError>
  readonly onRetry: () => void
}

/** Shows a concise load failure message with a recovery action. */
export function PageError(props: PageErrorProps) {
  return (
    <div className="flex flex-col items-start gap-3 py-2">
      <p role="alert" className="break-words text-sm text-destructive [overflow-wrap:anywhere]">
        {pageErrorMessage(props.cause)}
      </p>
      <Button type="button" variant="outline" onClick={props.onRetry}>
        Try again
      </Button>
    </div>
  )
}
