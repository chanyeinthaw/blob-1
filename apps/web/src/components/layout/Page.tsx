import type { ApiError } from '~/lib/client/api.ts'
import { Cause, Option } from 'effect'
import type { ReactNode } from 'react'

import { Button } from '~/components/ui/button'
import { cn } from '~/lib/utils'

export const focusRingClassName =
  'outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring/40'

export const panelClassName =
  'flex min-h-0 flex-1 bg-background md:relative md:z-10 md:overflow-hidden md:rounded-l-2xl md:shadow-[0_1px_4px_rgb(0_0_0/0.06),0_8px_28px_rgb(0_0_0/0.10)]'

export const scrollClassName =
  'min-w-0 flex-1 px-5 pb-[max(2.5rem,env(safe-area-inset-bottom))] md:flex md:min-h-0 md:flex-col md:overflow-y-auto md:pt-4 md:pb-10 md:px-8'

export type ColumnWidth = 'form' | 'wide' | 'full'

export const columnClassName = {
  form: 'max-w-[720px]',
  wide: 'max-w-[1120px]',
  full: 'max-w-none',
} satisfies Record<ColumnWidth, string>

export const tableRowHoverClassName = 'transition-colors hover:bg-border/40'

interface SectionProps {
  readonly title: string
  readonly titleExtra?: ReactNode
  readonly action?: ReactNode
  readonly className?: string
  readonly children: ReactNode
}

export function Section(props: SectionProps) {
  return (
    <section className={cn('mt-8 first:mt-0', props.className)}>
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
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
  readonly labelExtra?: ReactNode
  readonly children: ReactNode
}

export function FieldRow(props: FieldRowProps) {
  return (
    <div className="grid gap-1.5 py-2 md:grid-cols-[104px_minmax(0,1fr)] md:items-start md:gap-4 md:py-1.5">
      <div className="flex min-w-0 items-center gap-1.5 md:pt-1.5">
        {props.id !== undefined ? (
          <label htmlFor={props.id} className="text-sm font-medium text-muted-foreground">
            {props.label}
          </label>
        ) : (
          <span id={props.labelId} className="text-sm font-medium text-muted-foreground">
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
    <p id={props.id} role="alert" className="mt-1.5 px-3.5 text-xs text-destructive">
      {props.children}
    </p>
  )
}

interface EmptyLineProps {
  readonly children: ReactNode
}

export function EmptyLine(props: EmptyLineProps) {
  return <p className="py-2 text-sm text-muted-foreground">{props.children}</p>
}

function pageErrorMessage(cause: Cause.Cause<ApiError>) {
  return Option.match(Cause.findErrorOption(cause), {
    onNone: () => 'Something went wrong. Try again.',
    onSome: error => error.message,
  })
}

interface PageErrorProps {
  readonly cause: Cause.Cause<ApiError>
  readonly onRetry: () => void
}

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
