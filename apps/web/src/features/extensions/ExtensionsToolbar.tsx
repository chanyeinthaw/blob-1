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
          className="flex shrink-0 gap-0.5 rounded-lg bg-secondary p-0.5"
        >
          {[false, true].map(running => (
            <Button
              key={String(running)}
              size="xs"
              variant="ghost"
              className="h-8 flex-1 gap-1.5 rounded-md px-2.5 text-xs text-muted-foreground tabular-nums aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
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
      <ToolbarButton label="Add extension" icon={Plus} onClick={props.onAdd} />
    </PanelToolbar>
  )
}
