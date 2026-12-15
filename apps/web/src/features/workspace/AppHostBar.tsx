import type { Panel } from '@blob-1/contracts'
import { useAtomSet, useAtomValue } from '@effect/atom-react'
import { AsyncResult } from 'effect/reactivity'
import { ChevronDown, MessageSquare, X } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu'
import { extensionsPageAtom } from '~/features/extensions/extensionsState'
import { AppIcon } from './AppIcon'
import {
  activePanelIdAtom,
  mobileScreenAtom,
  panelsAtom,
  surfaceInfo,
  useWorkspace,
} from './workspaceState'

function useMiniAppIcons() {
  const result = useAtomValue(extensionsPageAtom)
  const extensions = AsyncResult.isSuccess(result) ? result.value.extensions : []
  return new Map(extensions.flatMap(ext => (ext.app ? [[ext.id, ext.app] as const] : [])))
}

interface PanelIconProps {
  readonly panel: Panel
  readonly icons: ReturnType<typeof useMiniAppIcons>
}
function PanelIcon({ panel, icons }: PanelIconProps) {
  const app = panel.ui.component === 'MiniApp' ? icons.get(panel.ui.id) : undefined
  return <AppIcon size="sm" ui={panel.ui} icon={app?.icon} iconBackground={app?.iconBackground} />
}

/** The mobile app host's top bar: close on the left, and the app title opens a menu to switch apps or return to chat. */
export function AppHostBar() {
  const panels = useAtomValue(panelsAtom)
  const activeId = useAtomValue(activePanelIdAtom)
  const setScreen = useAtomSet(mobileScreenAtom)
  const { apply } = useWorkspace()
  const icons = useMiniAppIcons()
  const active = panels.find(panel => panel.id === activeId) ?? panels[0]
  if (!active) return null
  const others = panels.filter(panel => panel.id !== active.id)
  const close = () => {
    apply({ action: 'close', id: active.id })
    setScreen('chat')
  }
  return (
    <header className="grid shrink-0 grid-cols-[44px_minmax(0,1fr)_44px] items-center px-2 pt-[max(0.25rem,env(safe-area-inset-top))] pb-2 text-white lg:hidden">
      <button
        type="button"
        aria-label={'Close ' + surfaceInfo(active.ui).label}
        onClick={close}
        className="grid size-11 place-items-center rounded-full hover:bg-white/10"
      >
        <X className="size-6" />
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger className="mx-auto flex max-w-full min-w-0 items-center gap-2 rounded-full px-3 py-1.5 hover:bg-white/10 data-popup-open:bg-white/10">
          <PanelIcon panel={active} icons={icons} />
          <span className="truncate text-base font-medium">{surfaceInfo(active.ui).label}</span>
          <ChevronDown className="size-4 shrink-0 opacity-70" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="center" className="w-64">
          <DropdownMenuItem onClick={() => setScreen('chat')}>
            <MessageSquare />
            Back to chat
          </DropdownMenuItem>
          {others.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>Open apps</DropdownMenuLabel>
                {others.map(panel => (
                  <DropdownMenuItem
                    key={panel.id}
                    onClick={() => apply({ action: 'focus', id: panel.id })}
                  >
                    <PanelIcon panel={panel} icons={icons} />
                    <span className="truncate">{surfaceInfo(panel.ui).label}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onClick={() => {
              apply({ action: 'close', id: active.id, scope: 'all' })
              setScreen('chat')
            }}
          >
            Close all apps
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  )
}
