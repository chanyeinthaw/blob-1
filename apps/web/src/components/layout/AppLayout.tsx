import { useAtomRefresh, useAtomValue } from '@effect/atom-react'
import { Link, useNavigate, useRouterState, type LinkProps } from '@tanstack/react-router'
import { AsyncResult } from 'effect/reactivity'
import { Inbox, MessageSquare, Settings, type LucideIcon } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'

import { BlobTile } from '~/components/BlobMark'
import { PageError, focusRingClassName } from '~/components/layout/Page'
import { SignOut } from '~/components/layout/Shell'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { ModelsPage } from '~/features/models/ModelsPage'
import { modelsPageAtom } from '~/features/models/modelsState'
import {
  getActivePushSubscription,
  showBrowserNotification,
  syncTabBadge,
  unreadSummaryAtom,
} from '~/lib/notifications'
import { matchCached, useChangeRefresh } from '~/lib/useBackgroundRefresh'
import { cn } from '~/lib/utils'

interface AppLayoutProps {
  readonly children: ReactNode
}

/** Root authenticated layout with first-run model setup, desktop left icon rail, and mobile bottom nav. */
export function AppLayout(props: AppLayoutProps) {
  const result = useAtomValue(modelsPageAtom)
  const retry = useAtomRefresh(modelsPageAtom)
  useChangeRefresh('models', retry)
  return matchCached(result, {
    onInitial: () => <div className="m-auto text-muted-foreground">Connecting…</div>,
    onFailure: f => (
      <div className="m-auto">
        <PageError cause={f.cause} onRetry={retry} />
      </div>
    ),
    onSuccess: ({ models }) => <ReadyApp needsSetup={!models.main}>{props.children}</ReadyApp>,
  })
}

interface SetupProps {
  readonly onFinish: () => void
}

function Setup({ onFinish }: SetupProps) {
  return (
    <div className="pointer-events-none absolute inset-0 grid place-items-center px-3 py-6">
      <div className="pointer-events-auto flex max-h-[calc(100dvh-48px)] w-full max-w-[680px] flex-col gap-3">
        <div className="flex shrink-0 items-center gap-2">
          <BlobTile className="size-8 rounded-full" />
          <div className="float-bar rounded-2xl rounded-bl-sm px-4 py-3">
            Which models should I use?
          </div>
        </div>
        <div className="panel-card flex min-h-0 flex-col overflow-hidden rounded-[24px] bg-background">
          <ModelsPage onFinish={onFinish} />
        </div>
      </div>
    </div>
  )
}

interface ReadyAppProps {
  readonly needsSetup: boolean
  readonly children: ReactNode
}

function ReadyApp({ needsSetup, children }: ReadyAppProps) {
  const [setup, setSetup] = useState(needsSetup)
  const navigate = useNavigate()
  const pathname = useRouterState({ select: state => state.location.pathname })
  const unreadResult = useAtomValue(unreadSummaryAtom)
  const refreshUnread = useAtomRefresh(unreadSummaryAtom)
  useChangeRefresh('chat', refreshUnread)
  useChangeRefresh('inbox', refreshUnread)

  const summary = AsyncResult.isSuccess(unreadResult) ? unreadResult.value : null
  const chatUnread = summary?.mainUnread ?? 0
  const inboxUnread = summary?.inboxUnread ?? 0
  const latest = summary?.latest ?? null
  const lastSeenIdRef = useRef<number | null>(null)
  const showFloatingNav = !(pathname === '/settings' || pathname.startsWith('/settings/'))

  useEffect(() => {
    syncTabBadge(chatUnread + inboxUnread)
  }, [chatUnread, inboxUnread])

  useEffect(() => {
    if (!summary) return
    const latestId = latest?.id ?? 0
    if (lastSeenIdRef.current === null) {
      lastSeenIdRef.current = latestId
      return
    }
    if (!latest || latestId <= lastSeenIdRef.current) return
    lastSeenIdRef.current = latestId
    void getActivePushSubscription()
      .then(sub => {
        if (sub !== null) return
        showBrowserNotification(latest, url => {
          void navigate({ to: url })
        })
      })
      .catch(() => undefined)
  }, [summary, latest, navigate])

  if (setup) {
    return (
      <main className="relative size-full bg-shelf">
        <div className="absolute top-3 right-3">
          <SignOut />
        </div>
        <Setup onFinish={() => setSetup(false)} />
      </main>
    )
  }

  return (
    <div
      data-mobile-nav={showFloatingNav ? 'visible' : 'hidden'}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background md:flex-row md:bg-shelf"
    >
      <IconRail chatUnread={chatUnread} inboxUnread={inboxUnread} />
      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{children}</main>
      {showFloatingNav && <BottomNav chatUnread={chatUnread} inboxUnread={inboxUnread} />}
    </div>
  )
}

interface NavItem {
  readonly to: NonNullable<LinkProps['to']>
  readonly label: string
  readonly icon: LucideIcon
  readonly match: (pathname: string) => boolean
  readonly badge?: number
}

function useNavItems(chatUnread: number, inboxUnread: number): ReadonlyArray<NavItem> {
  return [
    {
      to: '/',
      label: 'Chat',
      icon: MessageSquare,
      match: pathname => pathname === '/' || pathname.startsWith('/t/'),
      badge: chatUnread,
    },
    {
      to: '/inbox',
      label: 'Inbox',
      icon: Inbox,
      match: pathname => pathname === '/inbox' || pathname.startsWith('/inbox/'),
      badge: inboxUnread,
    },
    {
      to: '/settings',
      label: 'Settings',
      icon: Settings,
      match: pathname => pathname === '/settings' || pathname.startsWith('/settings/'),
    },
  ]
}

interface NavProps {
  readonly chatUnread: number
  readonly inboxUnread: number
}

function IconRail({ chatUnread, inboxUnread }: NavProps) {
  const pathname = useRouterState({ select: state => state.location.pathname })
  const items = useNavItems(chatUnread, inboxUnread)
  const primary = items.filter(item => item.to !== '/settings')
  const settings = items.find(item => item.to === '/settings')

  return (
    <nav
      aria-label="Primary"
      className="hidden w-12 shrink-0 flex-col items-center bg-shelf pt-3.5 pb-2.5 md:flex"
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <Link
              to="/"
              aria-label="Blob-1"
              className={cn(
                'grid size-8 place-items-center rounded-[8px] transition-colors hover:bg-accent',
                focusRingClassName,
              )}
            >
              <BlobTile />
            </Link>
          }
        />
        <TooltipContent side="right" sideOffset={8}>
          Blob-1
        </TooltipContent>
      </Tooltip>

      <div className="mt-3 flex flex-col items-center gap-1.5">
        {primary.map(item => (
          <RailItem key={item.to} item={item} active={item.match(pathname)} />
        ))}
      </div>

      <div className="mt-auto flex flex-col items-center gap-1.5">
        {settings && <RailItem item={settings} active={settings.match(pathname)} />}
        <SignOut />
      </div>
    </nav>
  )
}

interface RailItemProps {
  readonly item: NavItem
  readonly active: boolean
}

function RailItem({ item, active }: RailItemProps) {
  const Icon = item.icon
  const unread = item.badge ?? 0

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            to={item.to}
            aria-label={unread > 0 ? `${item.label} (${unread})` : item.label}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'relative grid size-8 place-items-center rounded-[8px] transition-colors',
              focusRingClassName,
              active
                ? 'bg-nav-active text-foreground'
                : 'text-muted-foreground hover:bg-accent hover:text-foreground',
            )}
          >
            <Icon className="size-3.5" strokeWidth={active ? 2 : 1.75} />
            {unread > 0 && (
              <span
                aria-hidden="true"
                className="absolute top-0.5 right-0.5 flex min-w-3.5 items-center justify-center rounded-full bg-primary px-1 text-[9px] font-semibold leading-[14px] text-primary-foreground tabular-nums"
              >
                {unread > 99 ? '99+' : unread}
              </span>
            )}
          </Link>
        }
      />
      <TooltipContent side="right" sideOffset={8}>
        {unread > 0 ? `${item.label} · ${unread}` : item.label}
      </TooltipContent>
    </Tooltip>
  )
}

function BottomNav({ chatUnread, inboxUnread }: NavProps) {
  const pathname = useRouterState({ select: state => state.location.pathname })
  const items = useNavItems(chatUnread, inboxUnread)

  return (
    <div className="mobile-bottom-nav pointer-events-none fixed inset-x-0 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-40 flex justify-center px-3 md:hidden">
      <nav
        aria-label="Primary"
        className="pointer-events-auto flex h-[56px] items-center rounded-[28px] border border-border bg-card/80 p-1 shadow-[var(--shadow-popover)] backdrop-blur-[20px] backdrop-saturate-[1.8]"
      >
        {items.map(item => {
          const Icon = item.icon
          const active = item.match(pathname)
          const unread = item.badge ?? 0
          return (
            <Link
              key={item.to}
              to={item.to}
              aria-label={unread > 0 ? `${item.label} (${unread})` : item.label}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'relative grid h-12 w-[68px] place-items-center rounded-full transition-colors',
                focusRingClassName,
                active ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Icon className="size-[21px]" strokeWidth={active ? 2 : 1.75} aria-hidden="true" />
              {unread > 0 && (
                <span
                  aria-hidden="true"
                  className="absolute top-2 right-3.5 flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-[16px] text-primary-foreground tabular-nums"
                >
                  {unread > 99 ? '99+' : unread}
                </span>
              )}
            </Link>
          )
        })}
      </nav>
    </div>
  )
}
