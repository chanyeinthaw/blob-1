import type { ExtensionItem } from '@blob-1/contracts'
import { useAtomRefresh, useAtomValue } from '@effect/atom-react'
import { Link, Outlet, useRouterState, type LinkProps } from '@tanstack/react-router'
import { AsyncResult } from 'effect/reactivity'
import {
  Blocks,
  BookOpen,
  CalendarClock,
  ChevronLeft,
  HardDriveDownload,
  KeyRound,
  PanelLeft,
  Plug,
  Puzzle,
  SlidersHorizontal,
  Sparkles,
  type LucideIcon,
} from 'lucide-react'
import { createContext, useContext, useEffect, useState } from 'react'

import { focusRingClassName } from '~/components/layout/Page'
import { ToolbarTarget } from '~/components/layout/PanelToolbar'
import { SignOutRow } from '~/components/layout/Shell'
import { SplitGroupLabel, SplitItem } from '~/components/layout/SplitPage'
import { Button } from '~/components/ui/button'
import { Sheet, SheetContent, SheetTitle } from '~/components/ui/sheet'
import { backupsPageAtom } from '~/features/backups/backupsState'
import { skillsPageAtom } from '~/features/bots/skillsState'
import { extensionsPageAtom } from '~/features/extensions/extensionsState'
import { generalPageAtom } from '~/features/general/generalState'
import { mcpPageAtom } from '~/features/mcp/mcpState'
import { schedulesPageAtom } from '~/features/schedules/schedulesState'
import { secretsPageAtom } from '~/features/secrets/secretsState'
import { registry } from '~/lib/registry'
import { useChangeRefresh } from '~/lib/useBackgroundRefresh'
import { cn } from '~/lib/utils'

const SettingsTitleContext = createContext<((title: string | null) => void) | null>(null)

export function useSettingsTitleOverride(title: string | null) {
  const setOverride = useContext(SettingsTitleContext)
  useEffect(() => {
    setOverride?.(title)
    return () => setOverride?.(null)
  }, [setOverride, title])
}

interface SettingsNavItem {
  readonly to: NonNullable<LinkProps['to']>
  readonly label: string
  readonly icon: LucideIcon
  readonly match: (pathname: string) => boolean
}

const BUILTIN_SETTINGS: ReadonlyArray<SettingsNavItem> = [
  {
    to: '/settings/general',
    label: 'General',
    icon: SlidersHorizontal,
    match: p => p === '/settings' || p === '/settings/' || p === '/settings/general',
  },
  {
    to: '/settings/models',
    label: 'Models',
    icon: Sparkles,
    match: p => p === '/settings/models' || p === '/settings/providers',
  },
  {
    to: '/settings/schedules',
    label: 'Schedules',
    icon: CalendarClock,
    match: p => p === '/settings/schedules',
  },
  {
    to: '/settings/skills',
    label: 'Skills',
    icon: BookOpen,
    match: p => p === '/settings/skills',
  },
  {
    to: '/settings/secrets',
    label: 'Secrets',
    icon: KeyRound,
    match: p => p === '/settings/secrets',
  },
  {
    to: '/settings/mcp',
    label: 'MCP',
    icon: Plug,
    match: p => p === '/settings/mcp',
  },
  {
    to: '/settings/backups',
    label: 'Backups',
    icon: HardDriveDownload,
    match: p => p === '/settings/backups',
  },
]

function usePreloadSettings() {
  useEffect(() => {
    const preload = () => {
      registry.get(generalPageAtom)
      registry.get(schedulesPageAtom)
      registry.get(skillsPageAtom)
      registry.get(secretsPageAtom)
      registry.get(mcpPageAtom)
      registry.get(backupsPageAtom)
      registry.get(extensionsPageAtom)
    }
    if ('requestIdleCallback' in window) {
      const handle = window.requestIdleCallback(preload, { timeout: 3000 })
      return () => window.cancelIdleCallback(handle)
    }
    const handle = setTimeout(preload, 200)
    return () => clearTimeout(handle)
  }, [])
}

interface ExtensionSidebarIconProps {
  readonly extension: ExtensionItem
}

function ExtensionSidebarIcon({ extension }: ExtensionSidebarIconProps) {
  const icon = extension.app?.icon
  const background = extension.app?.iconBackground
  if (icon) {
    return (
      <span
        aria-hidden="true"
        className="grid size-4 shrink-0 place-items-center overflow-hidden rounded-[4px] ring-1 ring-black/5 ring-inset"
        style={{ backgroundColor: background }}
      >
        <img
          src={icon}
          alt=""
          className={cn('object-contain', background ? 'size-3/4' : 'size-full')}
        />
      </span>
    )
  }
  return <Puzzle className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
}

function resolveDetailTitle(pathname: string, extensions: ReadonlyArray<ExtensionItem>): string {
  const builtin = BUILTIN_SETTINGS.find(item => item.match(pathname))
  if (builtin) return builtin.label
  if (pathname === '/settings/extensions') return 'Extensions'
  if (pathname.startsWith('/settings/ext/')) {
    const id = decodeURIComponent(pathname.slice('/settings/ext/'.length))
    const found = extensions.find(ext => ext.id === id)
    return found?.app?.title ?? found?.name ?? id
  }
  return 'Settings'
}

/** 2-column Settings workspace on desktop, Linear-style slide-over drawer + detail header on mobile. */
export function SettingsLayout() {
  usePreloadSettings()
  const pathname = useRouterState({ select: state => state.location.pathname })
  const [toolbarTarget, setToolbarTarget] = useState<HTMLDivElement | null>(null)
  const [titleOverride, setTitleOverride] = useState<string | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)

  const extensionsResult = useAtomValue(extensionsPageAtom)
  const refreshExtensions = useAtomRefresh(extensionsPageAtom)
  useChangeRefresh('extensions', refreshExtensions)

  const extensions = AsyncResult.isSuccess(extensionsResult)
    ? extensionsResult.value.extensions
    : []
  const extensionUis = extensions.filter(ext => ext.enabled && ext.app !== undefined)
  const detailTitle = titleOverride ?? resolveDetailTitle(pathname, extensions)
  const hideDesktopHeader =
    pathname === '/settings/schedules' || pathname.startsWith('/settings/ext/')

  const renderSidebarItems = (onSelect?: () => void) => (
    <>
      {BUILTIN_SETTINGS.map(item => {
        const Icon = item.icon
        return (
          <SplitItem
            key={item.to}
            to={item.to}
            label={item.label}
            icon={
              <Icon
                className="size-[18px] shrink-0 md:size-3.5"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            }
            isActive={item.match(pathname)}
            onClick={onSelect}
            hideChevron
          />
        )
      })}

      <SplitGroupLabel>Extensions</SplitGroupLabel>
      <SplitItem
        to="/settings/extensions"
        label="Manage"
        icon={
          <Blocks
            className="size-[18px] shrink-0 md:size-3.5"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        }
        isActive={pathname === '/settings/extensions'}
        onClick={onSelect}
        hideChevron
      />
      {extensionUis.map(ext => (
        <SplitItem
          key={ext.id}
          to="/settings/ext/$id"
          params={{ id: ext.id }}
          label={ext.app?.title ?? ext.name}
          icon={<ExtensionSidebarIcon extension={ext} />}
          isActive={
            pathname === `/settings/ext/${encodeURIComponent(ext.id)}` ||
            pathname === `/settings/ext/${ext.id}`
          }
          onClick={onSelect}
          hideChevron
        />
      ))}
    </>
  )

  return (
    <SettingsTitleContext.Provider value={setTitleOverride}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-row bg-background md:bg-shelf">
        <aside className="hidden min-h-0 min-w-0 flex-col md:flex md:w-[236px] md:flex-none md:border-l md:border-border md:bg-shelf">
          <div className="flex h-12 shrink-0 items-center gap-2 px-4 pt-3.5 pb-2">
            <h1 className="mr-auto truncate text-[13px] font-medium tracking-[-0.01em] text-foreground">
              Settings
            </h1>
          </div>
          <nav
            aria-label="Settings"
            className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3 pt-1 pb-6"
          >
            {renderSidebarItems()}
          </nav>
        </aside>

        <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
          <SheetContent
            side="left"
            showCloseButton={false}
            className="w-[min(312px,84vw)] gap-0 rounded-r-[12px] border-r-0 bg-background p-0 shadow-[var(--shadow-dialog)] md:hidden"
          >
            <SheetTitle className="sr-only">Settings navigation</SheetTitle>
            <div className="flex shrink-0 items-center px-4 pt-4 pb-3">
              <Link
                to="/"
                onClick={() => setDrawerOpen(false)}
                className={cn(
                  'inline-flex h-10 items-center gap-1.5 rounded-full bg-secondary pr-4 pl-3 text-[15px] font-medium text-foreground transition-colors hover:bg-accent',
                  focusRingClassName,
                )}
              >
                <ChevronLeft className="size-4 text-muted-foreground" strokeWidth={2} />
                Back to app
              </Link>
            </div>
            <nav
              aria-label="Settings"
              className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-3 pt-1 pb-4"
            >
              {renderSidebarItems(() => setDrawerOpen(false))}
            </nav>
            <div className="shrink-0 px-3 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))]">
              <SignOutRow />
            </div>
          </SheetContent>
        </Sheet>

        <section className="linear-canvas flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden md:my-2 md:mr-2">
          <header
            className={cn(
              '@container/bar flex min-h-[52px] shrink-0 flex-wrap items-center gap-x-2 gap-y-2 border-b border-border/80 bg-background px-4 py-1.5 md:h-[44px] md:min-h-[44px] md:flex-nowrap md:gap-x-3 md:bg-transparent md:px-6 md:py-0',
              hideDesktopHeader && 'md:hidden',
            )}
          >
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Settings menu"
              onClick={() => setDrawerOpen(true)}
              className="-ml-2 size-11 shrink-0 rounded-full text-muted-foreground hover:bg-accent hover:text-foreground md:hidden"
            >
              <PanelLeft className="size-5" strokeWidth={1.75} />
            </Button>
            <h2 className="shrink-0 truncate text-[17px] font-semibold tracking-[-0.01em] text-foreground md:text-[13px] md:font-medium md:tracking-normal">
              {detailTitle}
            </h2>
            <div
              ref={setToolbarTarget}
              className="flex min-w-0 flex-1 items-center justify-end gap-1.5 empty:hidden"
            />
          </header>
          <ToolbarTarget.Provider value={toolbarTarget}>
            <div className="@container/calendar flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              <Outlet />
            </div>
          </ToolbarTarget.Provider>
        </section>
      </div>
    </SettingsTitleContext.Provider>
  )
}
