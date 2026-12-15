import { ContextMenu } from '@base-ui/react/context-menu'
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core'
import { restrictToHorizontalAxis } from '@dnd-kit/modifiers'
import {
  SortableContext,
  arrayMove,
  horizontalListSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import type { Panel } from '@blob-1/contracts'
import { useAtomValue } from '@effect/atom-react'
import { X } from 'lucide-react'
import { memo, useEffect, useMemo, useRef } from 'react'
import { DropdownMenuItem, DropdownMenuSeparator } from '~/components/ui/dropdown-menu'
import { registry } from '~/lib/registry'
import { cn } from '~/lib/utils'
import { isPanelActiveAtom, panelsAtom, surfaceInfo, useWorkspace } from './workspaceState'

export function TabStrip() {
  const panels = useAtomValue(panelsAtom)
  const { apply } = useWorkspace()
  const ids = useMemo(() => panels.map(p => p.id), [panels])
  const last = ids.length - 1
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToHorizontalAxis]}
      onDragEnd={({ active, over }) => {
        if (!over || active.id === over.id) return
        const from = ids.indexOf(String(active.id))
        const to = ids.indexOf(String(over.id))
        if (from >= 0 && to >= 0) apply({ action: 'reorder', order: arrayMove(ids, from, to) })
      }}
    >
      <SortableContext items={ids} strategy={horizontalListSortingStrategy}>
        <div className="scrollbar-hide flex min-w-0 flex-1 overflow-x-auto px-2 scroll-px-2">
          {panels.map((panel, index) => (
            <Tab key={panel.id} panel={panel} index={index} last={last} />
          ))}
        </div>
      </SortableContext>
    </DndContext>
  )
}
interface TabProps {
  readonly panel: Panel
  readonly index: number
  readonly last: number
}
const Tab = memo(function Tab({ panel, index, last }: TabProps) {
  const { apply } = useWorkspace()
  const selected = useAtomValue(isPanelActiveAtom(panel.id))
  const { Icon, label } = surfaceInfo(panel.ui)
  const ref = useRef<HTMLButtonElement>(null)
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({ id: panel.id })
  const move = (to: number) => {
    const ids = registry.get(panelsAtom).map(p => p.id)
    const from = ids.indexOf(panel.id)
    if (from >= 0) apply({ action: 'reorder', order: arrayMove(ids, from, to) })
  }
  const close = (scope?: 'others' | 'right' | 'all') =>
    apply({ action: 'close', id: panel.id, scope })

  useEffect(() => {
    if (!selected) return
    const reveal = () =>
      ref.current?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    reveal()
    window.addEventListener('resize', reveal)
    return () => window.removeEventListener('resize', reveal)
  }, [selected])
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger
        ref={setNodeRef}
        style={{ transform: CSS.Translate.toString(transform), transition }}
        className={cn(
          'group flex select-none h-[30px] shrink-0 items-center gap-1 rounded-t-xl border border-transparent px-2',
          isDragging && 'relative z-20 bg-white shadow-sm',
          selected && !isDragging
            ? 'active-workspace-tab relative z-10 border-border border-b-white bg-white'
            : 'text-muted-foreground hover:bg-black/5',
        )}
      >
        <button
          ref={ref}
          {...listeners}
          type="button"
          className="flex touch-none h-full max-w-44 items-center gap-2 px-1 text-[13px] font-medium"
          aria-pressed={selected}
          onPointerDown={e => {
            listeners?.onPointerDown?.(e)
            if (e.button === 0 && !selected) apply({ action: 'focus', id: panel.id })
          }}
          onClick={() => {
            if (!selected) apply({ action: 'focus', id: panel.id })
          }}
        >
          <Icon className="size-3.5 shrink-0" />
          <span className="truncate">{label}</span>
        </button>
        <button
          type="button"
          aria-label={'Close ' + label}
          className="grid size-5 place-items-center rounded-md text-muted-foreground hover:bg-zinc-200 hover:text-black"
          onClick={() => close()}
        >
          <X className="size-3.5" />
        </button>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Positioner className="z-50">
          <ContextMenu.Popup className="min-w-44 rounded-xl bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none">
            <DropdownMenuItem disabled={index === 0} onClick={() => move(0)}>
              Move to start
            </DropdownMenuItem>
            <DropdownMenuItem disabled={index === last} onClick={() => move(last)}>
              Move to end
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => close()}>Close tab</DropdownMenuItem>
            <DropdownMenuItem disabled={last === 0} onClick={() => close('others')}>
              Close other tabs
            </DropdownMenuItem>
            <DropdownMenuItem disabled={index === last} onClick={() => close('right')}>
              Close tabs to the right
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => close('all')}>Close all tabs</DropdownMenuItem>
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
})
