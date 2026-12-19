import { Popover } from '@base-ui/react/popover'
import { ListFilter, Search, type LucideIcon } from 'lucide-react'
import { createContext, useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'

export const ToolbarTarget = createContext<HTMLDivElement | null>(null)

interface PanelToolbarProps {
  readonly children: ReactNode
}

export function PanelToolbar({ children }: PanelToolbarProps) {
  const target = useContext(ToolbarTarget)
  return target ? createPortal(children, target) : null
}

export function PanelNavigation({ children }: PanelToolbarProps) {
  return (
    <header className="@container/bar flex min-h-[52px] shrink-0 flex-wrap items-center gap-2 border-b border-border/80 px-4 py-1.5 md:min-h-[44px] md:px-6">
      {children}
    </header>
  )
}

interface ToolbarButtonProps {
  readonly label: string
  readonly icon: LucideIcon
  readonly onClick: () => void
}

export function ToolbarButton({ label, icon: Icon, onClick }: ToolbarButtonProps) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button variant="ghost" size="icon-sm" aria-label={label} onClick={onClick}>
            <Icon />
          </Button>
        }
      />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

interface ToolbarFilterProps {
  readonly label: string
  readonly value: string
  readonly onChange: (value: string) => void
  readonly active?: boolean
  readonly children?: ReactNode
}

export function ToolbarFilter({ label, value, onChange, active, children }: ToolbarFilterProps) {
  const filters = (
    <>
      <div className="relative min-w-0 @md/bar:w-48">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          type="search"
          aria-label={label}
          placeholder={label}
          value={value}
          onChange={event => onChange(event.target.value)}
          className="rounded-[7px] bg-card pl-8 select-text md:h-7 md:text-[13px]"
        />
      </div>
      {children}
    </>
  )
  return (
    <>
      <div className="hidden min-w-0 items-center gap-1.5 @md/bar:flex">{filters}</div>
      <Popover.Root>
        <Popover.Trigger
          render={
            <Button
              variant={active || value.trim() ? 'outline' : 'ghost'}
              size="icon-sm"
              aria-label={label}
              className="@md/bar:hidden"
            >
              {children ? <ListFilter /> : <Search />}
            </Button>
          }
        />
        <Popover.Portal>
          <Popover.Positioner align="end" sideOffset={6} className="z-50">
            <Popover.Popup
              aria-label={label}
              className="grid w-64 max-w-(--available-width) gap-2 rounded-[10px] border border-border bg-popover p-2.5 shadow-[var(--shadow-popover)] outline-none"
            >
              {filters}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </>
  )
}
