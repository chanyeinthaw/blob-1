import type { Surface } from '@blob-1/contracts'
import { Maximize2, Sparkles } from 'lucide-react'
import { Suspense, useState } from 'react'

import { Button } from '~/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { Generated } from './Generated'

interface OpenUICardProps {
  readonly id: number
  readonly ui: Surface
}

/** Renders an OpenUI surface inline with an expand dialog for wide tables and charts. */
export function OpenUICard({ id, ui }: OpenUICardProps) {
  const [expanded, setExpanded] = useState(false)

  return (
    <div className="mt-2 first:mt-0">
      <div className="flex items-center gap-2 py-0.5">
        <Sparkles className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{ui.title}</span>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`Expand ${ui.title}`}
                onClick={() => setExpanded(true)}
                className="shrink-0 text-muted-foreground hover:text-foreground"
              >
                <Maximize2 className="size-3.5" />
              </Button>
            }
          />
          <TooltipContent>Expand</TooltipContent>
        </Tooltip>
      </div>
      <div className="mt-3 min-w-[min(240px,50vw)] overflow-x-auto pb-1">
        <Suspense fallback="Loading…">
          <Generated id={id} />
        </Suspense>
      </div>
      <Dialog open={expanded} onOpenChange={setExpanded}>
        <DialogContent className="flex max-h-[85dvh] max-w-[min(960px,92vw)] flex-col overflow-hidden sm:max-w-[min(960px,92vw)]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
              <span className="truncate">{ui.title}</span>
            </DialogTitle>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-auto pr-1">
            <Suspense fallback="Loading…">
              <Generated id={id} />
            </Suspense>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
