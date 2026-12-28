import type { ChatMessage } from '@blob-1/contracts'
import { Effect, Stream } from 'effect'
import { Mount, type View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { BlobMark } from '~/components/BlobMark'
import {
  CalendarClockIcon,
  LaptopIcon,
  ListChecksIcon,
  FolderIcon,
  InboxIcon,
  MessageSquareIcon,
  SearchIcon,
  SettingsIcon,
} from '~/components/icons'
import { focusRingClassName } from '~/components/layout/Page'
import { cn } from '~/lib/utils'
import { AppRoute, isFilesRoute, isInboxRoute, isSchedulesRoute, isSettingsRoute } from '~/routes'

/*
 * The app below 768px, which matches the iPhone app: one page at a time on a card that slides right
 * to uncover the menu under it. `styles.css` moves the parts by `--menu-x`, from 0 to 1.
 */

const EDGE_PX = 28
const LOCK_PX = 8
const FLICK_PX_PER_MS = 0.35

const menuWidth = () => Math.min(window.innerWidth * 0.78, 330)

function scrollsSideways(from: EventTarget | null, until: HTMLElement): boolean {
  let node = from instanceof Element ? from : null
  while (node && node !== until) {
    if (node.scrollWidth > node.clientWidth + 1) {
      const { overflowX } = getComputedStyle(node)
      if (overflowX === 'auto' || overflowX === 'scroll') return true
    }
    node = node.parentElement
  }
  return false
}

/**
 * Opens and closes the menu: by a sideways drag, by anything marked `data-menu-open`, and by the
 * shade over the card. A drag over code or a table scrolls that, except from the screen's left edge.
 */
export const AttachPhoneMenu = Mount.makeStream('AttachPhoneMenu', {}, (node: HTMLElement) =>
  Stream.unwrap(
    Effect.acquireRelease(
      Effect.sync(() => {
        const root = document.documentElement
        const phone = window.matchMedia('(max-width: 767px)')
        const listeners = new AbortController()
        const { signal } = listeners
        let open = false
        let shown = 0
        let drag: {
          readonly x: number
          readonly y: number
          readonly from: number
          readonly target: EventTarget | null
          locked: boolean
          lastX: number
          lastAt: number
          speed: number
        } | null = null

        const place = (x: number) => {
          shown = Math.min(1, Math.max(0, x))
          root.style.setProperty('--menu-x', String(shown))
        }
        const reveal = () => {
          root.style.setProperty('--menu-width', `${menuWidth()}px`)
          root.dataset.menu = 'shown'
        }
        const settle = (next: boolean) => {
          reveal()
          // The card has to be laid out where it is before it can move from there.
          void node.offsetWidth
          root.dataset.menuEase = ''
          open = next
          if (open && document.activeElement instanceof HTMLElement) document.activeElement.blur()
          if (!open && shown === 0) return rest()
          place(open ? 1 : 0)
        }
        const rest = () => {
          delete root.dataset.menuEase
          if (!open) delete root.dataset.menu
        }

        node.addEventListener(
          'transitionend',
          event => {
            if (event.target instanceof Element && event.target.matches('.phone-card')) rest()
          },
          { signal },
        )
        node.addEventListener(
          'click',
          event => {
            const target = event.target instanceof Element ? event.target : null
            if (target?.closest('[data-menu-open]')) settle(true)
            else if (target?.closest('.phone-shade, .phone-menu a')) settle(false)
          },
          { signal },
        )
        window.addEventListener(
          'keydown',
          event => {
            if (event.key === 'Escape' && open) settle(false)
          },
          { signal },
        )
        phone.addEventListener(
          'change',
          () => {
            open = false
            place(0)
            rest()
          },
          { signal },
        )
        node.addEventListener(
          'touchstart',
          event => {
            const touch = event.touches[0]
            drag = null
            if (!phone.matches || !touch || event.touches.length !== 1) return
            // Over a page opened from the first one, a drag goes back, which is the browser's.
            if (!open && node.dataset.phoneRoot !== 'true') return
            if (event.target instanceof Element && event.target.closest('.phone-sheet')) return
            drag = {
              x: touch.clientX,
              y: touch.clientY,
              from: open ? 1 : 0,
              target: event.target,
              locked: false,
              lastX: touch.clientX,
              lastAt: event.timeStamp,
              speed: 0,
            }
          },
          { passive: true, signal },
        )
        node.addEventListener(
          'touchmove',
          event => {
            const touch = event.touches[0]
            if (!drag || !touch) return
            const dx = touch.clientX - drag.x
            const dy = touch.clientY - drag.y
            if (!drag.locked) {
              if (Math.abs(dx) < LOCK_PX && Math.abs(dy) < LOCK_PX) return
              const sideways = Math.abs(dx) > Math.abs(dy) * 1.3
              const taken = drag.x >= EDGE_PX && scrollsSideways(drag.target, node)
              if (!sideways || (drag.from === 0 && (dx < 0 || taken))) {
                drag = null
                return
              }
              drag.locked = true
              if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
              delete root.dataset.menuEase
              reveal()
            }
            event.preventDefault()
            const elapsed = Math.max(1, event.timeStamp - drag.lastAt)
            drag.speed = (touch.clientX - drag.lastX) / elapsed
            drag.lastX = touch.clientX
            drag.lastAt = event.timeStamp
            place(drag.from + dx / menuWidth())
          },
          { passive: false, signal },
        )
        const release = (event: TouchEvent) => {
          const ended = drag
          drag = null
          if (!ended?.locked) return
          // A finger that rested before it lifted was not flicking.
          const speed = event.timeStamp - ended.lastAt > 80 ? 0 : ended.speed
          settle(Math.abs(speed) > FLICK_PX_PER_MS ? speed > 0 : shown > 0.5)
        }
        node.addEventListener('touchend', release, { signal })
        node.addEventListener('touchcancel', release, { signal })
        return { root, listeners }
      }),
      ({ root, listeners }) =>
        Effect.sync(() => {
          listeners.abort()
          delete root.dataset.menu
          delete root.dataset.menuEase
          root.style.removeProperty('--menu-x')
          root.style.removeProperty('--menu-width')
        }),
    ).pipe(Effect.as(Stream.never)),
  ),
)

export const phoneButtonClass = cn(
  'pointer-events-auto relative grid size-11 shrink-0 place-items-center rounded-full border border-white/80 bg-card/70 text-primary shadow-[0_4px_16px_rgba(0,0,0,0.1)] backdrop-blur-[18px] backdrop-saturate-[1.8]',
  focusRingClassName,
)

/** The blob that opens the menu. `styles.css` draws the unread count on it from `--menu-badge`. */
export function PhoneMenuButton<M>(h: Html.H<M>) {
  return h.button
    .attrs({ type: 'button', 'aria-label': 'Menu', 'data-menu-open': '' })
    .class(cn('phone-menu-button', phoneButtonClass))
    .children(BlobMark(h, 'size-[26px] text-primary'))
}

/** A page's header on a phone: round glass buttons at the sides, over a page that fades out under it. */
export function PhoneHeader<M, R = never>(
  h: Html.H<M>,
  options: {
    readonly left?: View.Content<M, R> | undefined
    readonly middle: View.Content<M, R>
    readonly right?: View.Content<M, R> | undefined
    readonly floating?: boolean | undefined
  },
) {
  return h.header
    .class(
      cn(
        'grid shrink-0 grid-cols-[minmax(44px,1fr)_minmax(0,auto)_minmax(44px,1fr)] items-center gap-2 px-3 md:hidden',
        options.floating === true
          ? 'pointer-events-none absolute inset-x-0 top-0 z-20 h-[76px] bg-linear-to-b from-background via-background/80 to-transparent pb-3'
          : 'h-16',
      ),
    )
    .children(
      h.div.class('flex justify-start').children(options.left ?? PhoneMenuButton(h)),
      h.div
        .class('pointer-events-auto flex min-w-0 justify-center text-[17px] font-semibold')
        .children(options.middle),
      h.div
        .class('pointer-events-auto flex items-center justify-end gap-1')
        .children(options.right ?? null),
    )
}

/** What a list calls the thread under `message`. */
function threadName(message: ChatMessage): string {
  const title = message.threadTitle?.trim()
  if (title) return title
  return (
    message.text
      .replaceAll(/\*\*|[`#>]/g, '')
      .replaceAll(/\s+/g, ' ')
      .trim() || 'Thread'
  )
}

/** The menu under the card: every page, and the threads among the latest messages. */
export function PhoneMenu<M>(
  h: Html.H<M>,
  options: {
    readonly route: AppRoute
    readonly chatUnread: number
    readonly inboxUnread: number
    readonly tasks: number
    readonly messages: ReadonlyArray<ChatMessage>
  },
) {
  const { route } = options
  const threads = options.messages
    .filter(message => (message.replyCount ?? 0) > 0)
    .toSorted((a, b) => (b.lastReplyAt ?? 0) - (a.lastReplyAt ?? 0))
  const onChat = route._tag === 'Chat' || route._tag === 'Thread' || route._tag === 'Search'
  const icon = { className: 'size-[21px] shrink-0 text-primary', strokeWidth: 1.9 }

  const row = (
    href: string,
    label: string,
    mark: View.Content<M>,
    active: boolean,
    count: number,
    color = 'bg-destructive',
  ) =>
    h.a
      .key(label)
      .attrs({ href, 'aria-current': active ? 'page' : undefined })
      .class(
        cn(
          'flex h-12 shrink-0 items-center gap-3 rounded-[14px] px-3 text-[17px] font-medium',
          focusRingClassName,
          active && 'bg-card',
        ),
      )
      .children(
        mark,
        h.span.class('mr-auto').children(label),
        count > 0
          ? h.span
              .class(
                cn(
                  'min-w-[22px] rounded-full px-1.5 text-center text-[12px] leading-[22px] font-semibold text-white tabular-nums',
                  color,
                ),
              )
              .children(count > 99 ? '99+' : String(count))
          : null,
      )

  return h.nav
    .attrs({ 'aria-label': 'Primary' })
    .class(
      'phone-menu absolute inset-y-0 left-0 flex-col gap-0.5 px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:hidden',
    )
    .children(
      h.a
        .attrs({ href: AppRoute.Search.href() })
        .class(
          cn(
            'mb-3 flex h-11 shrink-0 items-center gap-2.5 rounded-full bg-card px-4 text-[16px] text-muted-foreground',
            focusRingClassName,
          ),
        )
        .children(SearchIcon(h, { className: 'size-[18px]' }), 'Search'),
      row(AppRoute.Chat.href(), 'Chat', MessageSquareIcon(h, icon), onChat, options.chatUnread),
      row(
        AppRoute.Inbox.href(),
        'Inbox',
        InboxIcon(h, icon),
        isInboxRoute(route),
        options.inboxUnread,
      ),
      row(
        AppRoute.Tasks.href(),
        'Tasks',
        ListChecksIcon(h, icon),
        route._tag === 'Tasks',
        options.tasks,
        'bg-amber-600',
      ),
      row(
        AppRoute.Schedules.href(),
        'Schedules',
        CalendarClockIcon(h, icon),
        isSchedulesRoute(route),
        0,
      ),
      row(AppRoute.Files.href(), 'Files', FolderIcon(h, icon), isFilesRoute(route), 0),
      row(AppRoute.Machines.href(), 'Machines', LaptopIcon(h, icon), route._tag === 'Machines', 0),
      threads.length > 0
        ? h.p
            .class('px-3 pt-5 pb-1 text-[13px] font-semibold text-muted-foreground')
            .children('Threads')
        : null,
      h.div.class('scrollbar-hide min-h-0 flex-1 overflow-y-auto overscroll-contain').children(
        threads.map(thread =>
          h.a
            .key(String(thread.id))
            .attrs({ href: AppRoute.Thread.href({ params: { threadId: String(thread.id) } }) })
            .class(
              cn('flex h-10 items-center gap-2 rounded-xl px-3 text-[16px]', focusRingClassName),
            )
            .children(
              h.span.class('min-w-0 flex-1 truncate').children(threadName(thread)),
              (thread.unreadCount ?? 0) > 0
                ? h.span.class('size-2 shrink-0 rounded-full bg-primary')
                : null,
            ),
        ),
      ),
      row(AppRoute.Settings.href(), 'Settings', SettingsIcon(h, icon), isSettingsRoute(route), 0),
    )
}
