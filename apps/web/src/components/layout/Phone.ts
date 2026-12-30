import type { ChatMessage } from '@blob-1/contracts'
import { Effect, Stream } from 'effect'
import { Mount, type View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { BlobFace } from '~/components/BlobMark'
import { LineIcon } from '~/components/Icon'
import { ChevronLeftIcon } from '~/components/icons'
import { focusRingClassName } from '~/components/layout/Page'
import { cn } from '~/lib/utils'
import { AppRoute, isInboxRoute } from '~/routes'

/*
 * The app below 768px, which matches the iPhone app (`apps/ios/Sources/Shell.swift`): three tabs, and a
 * menu that slides in over the page while that blurs. `styles.css` moves it by `--menu-x`, from 0 to 1.
 */

const EDGE_PX = 28
const LOCK_PX = 8
const FLICK_PX_PER_MS = 0.35

/** How far a finger goes to open the menu. */
const REACH_PX = 260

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
 * Opens and closes the menu: by a sideways drag, by anything marked `data-menu-open`, and by a tap on
 * the menu, whether on one of its links or beside them. A drag over code or a table scrolls that, except from the screen's left edge.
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
            if (event.target instanceof Element && event.target.matches('.phone-menu')) rest()
          },
          { signal },
        )
        node.addEventListener(
          'click',
          event => {
            const target = event.target instanceof Element ? event.target : null
            if (target?.closest('[data-menu-open]')) settle(true)
            else if (target?.closest('.phone-menu')) settle(false)
            // A page under More grows out of its tile.
            const tile = target?.closest('[data-tile]')?.getBoundingClientRect()
            if (tile) {
              root.style.setProperty('--tile-x', `${tile.x + tile.width / 2}px`)
              root.style.setProperty('--tile-y', `${tile.y + tile.height / 2}px`)
            }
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
            place(drag.from + dx / REACH_PX)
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
        }),
    ).pipe(Effect.as(Stream.never)),
  ),
)

export const phoneButtonClass = cn(
  'pointer-events-auto relative grid size-11 shrink-0 place-items-center rounded-full border border-black/[0.06] bg-card/75 text-foreground shadow-[0_4px_16px_rgba(0,0,0,0.1)] backdrop-blur-[18px] backdrop-saturate-[1.8]',
  focusRingClassName,
)

export function PhoneMenuButton<M>(h: Html.H<M>) {
  return h.button
    .attrs({ type: 'button', 'aria-label': 'Menu', 'data-menu-open': '' })
    .class(phoneButtonClass)
    .children(
      h.span
        .class('flex flex-col gap-[6px]')
        .children(
          h.span.class('h-[2.2px] w-[19px] rounded-full bg-foreground'),
          h.span.class('h-[2.2px] w-3 rounded-full bg-foreground'),
        ),
    )
}

export function PhoneBackButton<M>(h: Html.H<M>, href: string, label: string) {
  return h.a
    .attrs({ href, 'aria-label': label })
    .class(phoneButtonClass)
    .children(ChevronLeftIcon(h, { className: 'mr-0.5 size-[22px]', strokeWidth: 2.2 }))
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
        'grid shrink-0 grid-cols-[minmax(44px,1fr)_minmax(0,auto)_minmax(44px,1fr)] gap-2 px-4 md:hidden',
        options.floating === true
          ? 'pointer-events-none absolute inset-x-0 top-0 z-20 h-[116px] items-start bg-linear-to-b from-background via-background/75 to-transparent pt-3'
          : 'h-16 items-center',
      ),
    )
    .children(
      h.div
        .class('pointer-events-auto flex justify-start')
        .children(options.left ?? PhoneMenuButton(h)),
      h.div
        .class('pointer-events-auto flex min-w-0 justify-center text-[17px] font-semibold')
        .children(options.middle),
      h.div
        .class('pointer-events-auto flex items-center justify-end gap-1')
        .children(options.right ?? null),
    )
}

type Tab = 'blob' | 'inbox' | 'more'

/** The tab that a page is under. The tabs show unless the page ends in a message box. */
export function tabOf(route: AppRoute): Tab {
  if (isInboxRoute(route)) return 'inbox'
  return ['Chat', 'Thread', 'Search'].includes(route._tag) ? 'blob' : 'more'
}

export const showsTabs = (route: AppRoute): boolean =>
  !['InboxItem', 'Thread', 'Search', 'File'].includes(route._tag)

const countLabel = (count: number) => (count > 99 ? '99+' : String(count))

/** Draws a line over the tabs while more of the page is below them. */
export const AttachTabLine = Mount.makeStream('AttachTabLine', {}, (node: HTMLElement) =>
  Stream.unwrap(
    Effect.acquireRelease(
      Effect.sync(() => {
        const card = node.parentElement
        let frame = 0
        const look = () => {
          frame = 0
          const hasMore = [...(card?.querySelectorAll('.overflow-y-auto') ?? [])].some(
            list =>
              list.clientHeight > 200 && list.scrollHeight - list.scrollTop - list.clientHeight > 1,
          )
          node.toggleAttribute('data-more', hasMore)
        }
        const soon = () => {
          frame ||= requestAnimationFrame(look)
        }
        const changes = new MutationObserver(soon)
        if (card) changes.observe(card, { childList: true, subtree: true })
        card?.addEventListener('scroll', soon, { capture: true, passive: true })
        window.addEventListener('resize', soon)
        soon()
        return () => {
          cancelAnimationFrame(frame)
          changes.disconnect()
          card?.removeEventListener('scroll', soon, { capture: true })
          window.removeEventListener('resize', soon)
        }
      }),
      stop => Effect.sync(stop),
    ).pipe(Effect.as(Stream.never)),
  ),
)

/** The tabs. Over the chat they lie on the fade behind its message box, and elsewhere on a solid bar. */
export function PhoneTabs<M>(
  h: Html.H<M>,
  options: { readonly route: AppRoute; readonly chatUnread: number; readonly inboxUnread: number },
) {
  const tab = tabOf(options.route)
  const at = { blob: 0, inbox: 1, more: 2 }[tab]
  const item = (id: Tab, label: string, href: string, picture: View.Content<M>, count: number) =>
    h.a
      .key(id)
      .attrs({
        href,
        'aria-label': count > 0 ? `${label}, ${count} unread` : label,
        'aria-current': tab === id ? 'page' : undefined,
      })
      .class(
        cn(
          'relative grid h-[46px] w-[70px] place-items-center rounded-full',
          tab === id ? 'text-foreground' : 'text-[#7d7d83]',
          focusRingClassName,
        ),
      )
      .children(
        picture,
        count > 0 && tab !== id
          ? h.span
              .class(
                'absolute top-[3px] right-[10px] min-w-[18px] rounded-full bg-primary px-1 text-center text-[11px] leading-[18px] font-bold text-white tabular-nums',
              )
              .children(countLabel(count))
          : null,
      )
  const mark = (name: 'inbox' | 'more') =>
    LineIcon(h, name, 'size-[25px]', tab === name ? 'solid' : 'line')
  return h.nav
    .attrs({ 'aria-label': 'Tabs', 'data-over': options.route._tag === 'Chat' ? '' : undefined })
    .class('phone-tabs z-40 shrink-0 justify-center md:hidden')
    .onMount(AttachTabLine())
    .children(
      h.div
        .class('relative flex gap-3.5')
        .children(
          h.span
            .attrs({ 'aria-hidden': 'true', style: `transform: translateX(${at * 84}px)` })
            .class(
              'absolute inset-y-0 left-0 w-[70px] rounded-full bg-[#e8e8eb] transition-transform duration-[380ms] ease-[cubic-bezier(0.3,1.25,0.5,1)] motion-reduce:transition-none',
            ),
          item(
            'blob',
            'Blob',
            AppRoute.Chat.href(),
            BlobFace(h, { mood: 'asleep', className: 'size-7' }),
            options.chatUnread,
          ),
          item('inbox', 'Inbox', AppRoute.Inbox.href(), mark('inbox'), options.inboxUnread),
          item('more', 'More', AppRoute.More.href(), mark('more'), 0),
        ),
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

/** The menu over the blurred page: the tabs, Files, and the threads among the latest messages. */
export function PhoneMenu<M>(
  h: Html.H<M>,
  options: {
    readonly chatUnread: number
    readonly inboxUnread: number
    readonly messages: ReadonlyArray<ChatMessage>
  },
) {
  const threads = options.messages
    .filter(message => (message.replyCount ?? 0) > 0)
    .toSorted((a, b) => (b.lastReplyAt ?? 0) - (a.lastReplyAt ?? 0))
  const row = (href: string, label: string, mark: View.Content<M>, count: number) =>
    h.a
      .key(label)
      .attrs({ href })
      .class(
        cn(
          'flex h-[54px] shrink-0 items-center gap-4 rounded-2xl text-[22px] font-medium',
          focusRingClassName,
        ),
      )
      .children(
        h.span.class('grid w-7 place-items-center').children(mark),
        label,
        count > 0
          ? h.span
              .class(
                'min-w-[22px] rounded-full bg-primary px-1.5 text-center text-[12px] leading-[22px] font-bold text-white tabular-nums',
              )
              .children(countLabel(count))
          : null,
      )
  const round = cn('grid h-[50px] w-[54px] place-items-center rounded-full', focusRingClassName)

  return h.nav
    .attrs({ 'aria-label': 'Primary' })
    .class('phone-menu absolute inset-0 z-50 md:hidden')
    .children(
      h.div
        .class(
          'phone-menu-list scrollbar-hide flex h-full max-w-[300px] flex-col overflow-y-auto overscroll-contain pt-7 pb-24 pl-7',
        )
        .children(
          row(
            AppRoute.Chat.href(),
            'Blob',
            BlobFace(h, { mood: 'asleep', className: 'size-7' }),
            options.chatUnread,
          ),
          row(
            AppRoute.Inbox.href(),
            'Inbox',
            LineIcon(h, 'inbox', 'size-[27px]'),
            options.inboxUnread,
          ),
          row(AppRoute.Files.href(), 'Files', LineIcon(h, 'files', 'size-[27px]'), 0),
          row(AppRoute.More.href(), 'More', LineIcon(h, 'more', 'size-[27px]'), 0),
          threads.length > 0
            ? h.p.class('shrink-0 pt-6 pb-1.5 text-[17px] font-semibold').children('Threads')
            : null,
          ...threads.map(thread =>
            h.a
              .key(`thread-${thread.id}`)
              .attrs({ href: AppRoute.Thread.href({ params: { threadId: String(thread.id) } }) })
              .class(
                cn(
                  'flex h-[46px] shrink-0 items-center gap-2 rounded-xl text-[17px]',
                  focusRingClassName,
                ),
              )
              .children(
                h.span.class('min-w-0 flex-1 truncate').children(threadName(thread)),
                (thread.unreadCount ?? 0) > 0
                  ? h.span.class('size-2 shrink-0 rounded-full bg-primary')
                  : null,
              ),
          ),
        ),
      h.div
        .class(
          'absolute right-6 bottom-[max(1rem,env(safe-area-inset-bottom))] flex gap-1 rounded-full border border-white/80 bg-card/80 shadow-[0_4px_16px_rgba(0,0,0,0.1)] backdrop-blur-[18px]',
        )
        .children(
          h.a
            .attrs({ href: AppRoute.Search.href(), 'aria-label': 'Search' })
            .class(round)
            .children(LineIcon(h, 'search', 'size-[25px]')),
          h.a
            .attrs({ href: AppRoute.Settings.href(), 'aria-label': 'Settings' })
            .class(round)
            .children(LineIcon(h, 'settings', 'size-[25px]')),
        ),
    )
}
