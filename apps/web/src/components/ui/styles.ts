import { cn } from '~/lib/utils'

export type ButtonVariant = 'default' | 'outline' | 'secondary' | 'ghost' | 'destructive' | 'link'
export type ButtonSize = 'default' | 'xs' | 'sm' | 'lg' | 'icon' | 'icon-xs' | 'icon-sm' | 'icon-lg'

const BUTTON_BASE =
  "group/button inline-flex shrink-0 items-center justify-center rounded-full border border-transparent bg-clip-padding text-[15px] font-medium whitespace-nowrap transition-colors outline-none select-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 active:not-aria-[haspopup]:translate-y-[0.5px] disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 md:rounded-[7px] md:text-[13px] [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 md:[&_svg:not([class*='size-'])]:size-3.5"

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  default: 'bg-primary text-primary-foreground hover:bg-primary-hover',
  outline:
    'border-input bg-card text-secondary-foreground shadow-[var(--shadow-card)] hover:border-[#c8c8cc] hover:bg-[#f5f5f6] hover:text-foreground aria-expanded:bg-[#f5f5f6] aria-expanded:text-foreground',
  secondary:
    'border-border bg-secondary text-secondary-foreground hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground',
  ghost:
    'text-muted-foreground hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground',
  destructive:
    'bg-destructive/10 text-destructive hover:bg-destructive/15 focus-visible:border-destructive/40 focus-visible:ring-destructive/20',
  link: 'text-primary underline-offset-4 hover:underline',
}

const BUTTON_SIZES: Record<ButtonSize, string> = {
  default:
    'h-11 gap-2 px-4 has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3 md:h-7 md:gap-1.5 md:px-2.5 md:has-data-[icon=inline-end]:pr-2 md:has-data-[icon=inline-start]:pl-2',
  xs: "h-9 gap-1.5 px-3 text-[14px] has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 md:h-6 md:gap-1 md:px-2 md:text-xs md:has-data-[icon=inline-end]:pr-1.5 md:has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5 md:[&_svg:not([class*='size-'])]:size-3",
  sm: "h-10 gap-1.5 px-3.5 text-[15px] has-data-[icon=inline-end]:pr-2.5 has-data-[icon=inline-start]:pl-2.5 md:h-6 md:px-2 md:text-xs md:has-data-[icon=inline-end]:pr-1.5 md:has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-4 md:[&_svg:not([class*='size-'])]:size-3.5",
  lg: 'h-12 gap-2 px-5 text-[16px] has-data-[icon=inline-end]:pr-3.5 has-data-[icon=inline-start]:pl-3.5 md:h-8 md:gap-1.5 md:px-3 md:text-[13px] md:has-data-[icon=inline-end]:pr-2.5 md:has-data-[icon=inline-start]:pl-2.5',
  icon: 'size-11 md:size-7',
  'icon-xs':
    "size-10 md:size-6 [&_svg:not([class*='size-'])]:size-4 md:[&_svg:not([class*='size-'])]:size-3.5",
  'icon-sm': 'size-11 md:size-7',
  'icon-lg': 'size-11 md:size-8',
}

export function buttonClass(options?: {
  readonly variant?: ButtonVariant | undefined
  readonly size?: ButtonSize | undefined
  readonly className?: string | undefined
}): string {
  return cn(
    BUTTON_BASE,
    BUTTON_VARIANTS[options?.variant ?? 'default'],
    BUTTON_SIZES[options?.size ?? 'default'],
    options?.className,
  )
}

export type BadgeVariant = 'default' | 'secondary' | 'destructive' | 'outline' | 'ghost' | 'link'

const BADGE_BASE =
  'group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border border-transparent px-2 py-0.5 text-[11px] font-medium whitespace-nowrap transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 aria-invalid:border-destructive aria-invalid:ring-destructive/20 [&>svg]:pointer-events-none [&>svg]:size-3!'

const BADGE_VARIANTS: Record<BadgeVariant, string> = {
  default: 'bg-primary text-primary-foreground',
  secondary: 'border-border bg-card text-muted-foreground',
  destructive: 'bg-destructive/10 text-destructive focus-visible:ring-destructive/20',
  outline: 'border-border bg-card text-secondary-foreground',
  ghost: 'text-muted-foreground hover:bg-muted hover:text-foreground',
  link: 'text-primary underline-offset-4 hover:underline',
}

export function badgeClass(variant: BadgeVariant = 'default', className?: string): string {
  return cn(BADGE_BASE, BADGE_VARIANTS[variant], className)
}

export function inputClass(className?: string): string {
  return cn(
    'h-12 w-full min-w-0 rounded-[16px] border border-input bg-card px-3 py-2 text-base text-foreground transition-colors outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-[13px] file:font-medium file:text-foreground placeholder:text-[#87888a] hover:border-[#c4c4c8] focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive md:h-8 md:rounded-[8px] md:py-1.5 md:text-[13px]',
    className,
  )
}

export function textareaClass(className?: string): string {
  return cn(
    'flex field-sizing-content min-h-16 w-full rounded-[20px] border border-input bg-card px-3 py-3 text-base leading-[1.45] text-foreground transition-colors outline-none placeholder:text-[#87888a] hover:border-[#c4c4c8] focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive md:rounded-[8px] md:py-2 md:text-[13px] md:leading-normal',
    className,
  )
}

export function labelClass(className?: string): string {
  return cn(
    'flex items-center gap-2 text-[14px] leading-none font-medium select-none md:text-[13px]',
    className,
  )
}

export const topLayerResetClass =
  'm-0 max-h-none max-w-none overflow-visible border-0 bg-transparent p-0'

export const dialogBackdropClass =
  'fixed inset-0 m-0 size-full max-h-none max-w-none border-0 bg-black/25 p-0 backdrop-blur-[1px] transition-opacity duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0'

export const dialogViewportClass =
  'fixed inset-0 z-50 m-0 grid size-full max-h-none max-w-none grid-cols-[minmax(0,1fr)] place-items-center overflow-y-auto border-0 bg-transparent p-4'

export const dialogPopupClass =
  'relative grid w-full min-w-0 max-w-[calc(100%-2rem)] grid-cols-[minmax(0,1fr)] gap-4 rounded-[28px] border border-border bg-card p-6 md:rounded-[12px] md:p-5 text-[13px] text-card-foreground shadow-[var(--shadow-dialog)] outline-none transition-all duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 sm:max-w-md'

export const dialogHeaderClass = 'flex flex-col gap-1.5 text-left'

export const dialogTitleClass = 'text-[20px] font-semibold text-foreground md:text-[15px]'

export const dialogDescriptionClass = 'text-[15px] md:text-[13px] text-muted-foreground'

export const dialogFooterClass = 'flex flex-col-reverse gap-2 sm:flex-row sm:justify-end'

export const sheetPopupClass =
  'fixed inset-y-0 right-0 z-50 flex h-full w-full flex-col border-l border-border bg-background text-foreground shadow-[var(--shadow-dialog)] outline-none transition-transform duration-150 data-starting-style:translate-x-full data-ending-style:translate-x-full'

export const tooltipPopupClass =
  'z-50 inline-flex w-fit max-w-xs items-center gap-1.5 rounded-[7px] bg-foreground px-2.5 py-1 text-xs text-background shadow-[var(--shadow-popover)] transition-opacity duration-100 data-starting-style:opacity-0 data-ending-style:opacity-0'

export const popoverPopupClass =
  'z-50 rounded-[10px] border border-border bg-popover p-2.5 text-popover-foreground shadow-[var(--shadow-popover)] outline-none transition-all duration-100 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0'

export const selectTriggerClass =
  'flex h-11 w-full items-center justify-between gap-1.5 rounded-full border border-input bg-card px-4 py-2 text-base whitespace-nowrap text-foreground md:shadow-[var(--shadow-card)] transition-colors outline-none select-none hover:border-[#c4c4c8] focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-50 md:h-8 md:rounded-[8px] md:px-2.5 md:py-1.5 md:text-[13px]'

export const selectPopupClass =
  'z-50 max-h-72 min-w-[var(--anchor-width,10rem)] overflow-y-auto rounded-[20px] border border-border bg-popover p-1.5 md:rounded-[10px] md:p-1 text-popover-foreground shadow-[var(--shadow-popover)] outline-none'

export const selectItemClass =
  'relative flex w-full cursor-default items-center justify-between gap-2 rounded-[14px] px-3 py-2.5 text-[16px] text-popover-foreground md:rounded-[6px] md:px-2.5 outline-none select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 md:py-1.5 md:text-[13px]'

export const toggleGroupClass =
  'inline-flex h-10 items-center gap-1 rounded-[10px] bg-secondary p-1 md:h-7 md:rounded-[8px] md:p-0.5'

export const toggleItemClass =
  'inline-flex h-full items-center justify-center rounded-[7px] px-3 text-[14px] font-medium text-muted-foreground transition-colors hover:text-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-[var(--shadow-card)] md:rounded-[6px] md:px-2.5 md:text-[12px]'
