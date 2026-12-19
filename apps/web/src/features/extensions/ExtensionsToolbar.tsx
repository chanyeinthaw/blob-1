import { Plus, RefreshCw } from 'lucide-react'
import { ToolbarButton, ToolbarFilter, PanelToolbar } from '~/components/layout/PanelToolbar'
import { Button } from '~/components/ui/button'

interface ExtensionsToolbarProps {
  readonly query: string
  readonly onQueryChange: (query: string) => void
  readonly running: boolean
  readonly onRunningChange: (running: boolean) => void
  readonly total: number
  readonly live: number
  readonly onRefresh: () => void
  readonly onAdd: () => void
}

export function ExtensionsToolbar(props: ExtensionsToolbarProps) {
  return (
    <PanelToolbar>
      <ToolbarFilter
        label="Filter extensions"
        value={props.query}
        onChange={props.onQueryChange}
        active={props.running}
      >
        <fieldset
          aria-label="Extension status"
          className="flex h-7 shrink-0 items-center gap-0.5 rounded-[8px] bg-secondary p-0.5"
        >
          {[false, true].map(running => (
            <Button
              key={String(running)}
              size="xs"
              variant="ghost"
              className="h-full flex-1 gap-1.5 rounded-[6px] px-2.5 text-[12px] font-medium text-muted-foreground tabular-nums aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-[var(--shadow-card)]"
              aria-pressed={props.running === running}
              onClick={() => props.onRunningChange(running)}
            >
              {running ? 'Running' : 'All'}
              <span className="text-muted-foreground">{running ? props.live : props.total}</span>
            </Button>
          ))}
        </fieldset>
      </ToolbarFilter>
      <ToolbarButton label="Refresh extensions" icon={RefreshCw} onClick={props.onRefresh} />
      <Button type="button" size="sm" onClick={props.onAdd}>
        <Plus /> Add extension
      </Button>
    </PanelToolbar>
  )
}
