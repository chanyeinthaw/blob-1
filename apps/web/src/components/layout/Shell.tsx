import { useAtomSet, useAtomValue } from '@effect/atom-react'
import { Navigate, useNavigate } from '@tanstack/react-router'
import { AsyncResult } from 'effect/reactivity'
import { LogOut } from 'lucide-react'
import { type ReactNode, useEffect } from 'react'
import { toast } from 'sonner'
import { ConfirmDialog } from '~/components/ConfirmDialog'
import { Button } from '~/components/ui/button'
import { signOutAtom, unauthorizedAtom } from '~/features/session/connection'
import { clearSignedIn } from '~/lib/session'
import { ShellMachinesProvider } from '~/lib/shellMachines'

function useSignOut() {
  const signOut = useAtomSet(signOutAtom, { mode: 'promise' })
  const navigate = useNavigate()
  return () => {
    signOut().then(
      () => {
        clearSignedIn()
        return navigate({ to: '/login', replace: true })
      },
      () => toast.error('Sign out failed. Try again.'),
    )
  }
}

function UnauthorizedRedirect() {
  const result = useAtomValue(unauthorizedAtom)
  const unauthorized = AsyncResult.getOrElse(result, () => false)
  useEffect(() => {
    if (unauthorized) clearSignedIn()
  }, [unauthorized])
  return unauthorized ? <Navigate to="/login" replace /> : null
}

interface ShellProps {
  readonly children: ReactNode
}

export function SignOut() {
  const signOut = useSignOut()
  return (
    <ConfirmDialog
      title="Sign out?"
      confirmLabel="Sign out"
      confirmVariant="default"
      tooltip="Sign out"
      tooltipSide="right"
      tooltipSideOffset={12}
      onConfirm={signOut}
      trigger={
        <Button
          variant="ghost"
          size="icon"
          aria-label="Sign out"
          className="size-8 rounded-[8px] text-muted-foreground hover:bg-accent hover:text-foreground md:size-8"
        >
          <LogOut className="size-3.5" strokeWidth={1.75} />
        </Button>
      }
    />
  )
}

export function SignOutRow() {
  const signOut = useSignOut()
  return (
    <ConfirmDialog
      title="Sign out?"
      confirmLabel="Sign out"
      confirmVariant="default"
      onConfirm={signOut}
      trigger={
        <Button
          variant="ghost"
          className="h-11 w-full justify-start gap-3 rounded-[10px] px-3 text-[16px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground md:hidden"
        >
          <LogOut className="size-[18px] shrink-0" strokeWidth={1.75} />
          Sign out
        </Button>
      }
    />
  )
}
const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
])

const KEYBOARD_HEIGHT_DELTA_PX = 140
const TAP_SLOP_PX = 10

function isEditableInput(element: Element | null): element is HTMLElement {
  if (!(element instanceof HTMLElement)) return false
  if (element instanceof HTMLTextAreaElement) return !element.disabled && !element.readOnly
  if (element instanceof HTMLInputElement) {
    return !element.disabled && !element.readOnly && !NON_TEXT_INPUT_TYPES.has(element.type)
  }
  return element.isContentEditable
}

function isTouchIOS(): boolean {
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  )
}

function revealInInnerScroller(element: Element | null, visibleHeight: number) {
  if (!isEditableInput(element)) return
  const rect = element.getBoundingClientRect()
  const overflow = rect.bottom - (visibleHeight - 16)
  if (overflow <= 0) return
  let ancestor = element.parentElement
  while (ancestor && !ancestor.classList.contains('app-shell')) {
    const style = window.getComputedStyle(ancestor)
    if (
      (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
      ancestor.scrollHeight > ancestor.clientHeight
    ) {
      ancestor.scrollTop += overflow
      return
    }
    ancestor = ancestor.parentElement
  }
}

function setupIOSFocusLock(): () => void {
  let tap: {
    readonly target: HTMLElement
    readonly x: number
    readonly y: number
    moved: boolean
  } | null = null

  const onTouchStart = (event: TouchEvent) => {
    tap = null
    if (event.touches.length !== 1) return
    const target =
      event.target instanceof Element
        ? event.target.closest('input, textarea, [contenteditable="true"]')
        : null
    if (!isEditableInput(target) || document.activeElement === target) return
    const touch = event.touches[0]
    if (!touch) return
    tap = { target, x: touch.clientX, y: touch.clientY, moved: false }
  }

  const onTouchMove = (event: TouchEvent) => {
    if (!tap || tap.moved) return
    const touch = event.touches[0]
    if (!touch) return
    if (
      Math.abs(touch.clientX - tap.x) > TAP_SLOP_PX ||
      Math.abs(touch.clientY - tap.y) > TAP_SLOP_PX
    ) {
      tap.moved = true
    }
  }

  const onTouchEnd = (event: TouchEvent) => {
    const pending = tap
    tap = null
    if (!pending || pending.moved || event.changedTouches.length !== 1) return
    if (!pending.target.isConnected || document.activeElement === pending.target) return
    event.preventDefault()
    pending.target.focus({ preventScroll: true })
  }

  const clearTap = () => {
    tap = null
  }

  document.addEventListener('touchstart', onTouchStart, { passive: true, capture: true })
  document.addEventListener('touchmove', onTouchMove, { passive: true, capture: true })
  document.addEventListener('touchend', onTouchEnd, { passive: false, capture: true })
  document.addEventListener('touchcancel', clearTap, { passive: true, capture: true })

  return () => {
    document.removeEventListener('touchstart', onTouchStart, true)
    document.removeEventListener('touchmove', onTouchMove, true)
    document.removeEventListener('touchend', onTouchEnd, true)
    document.removeEventListener('touchcancel', clearTap, true)
  }
}

interface ViewportTracker {
  lastWidth: number
  baseHeight: number
  wasKeyboardOpen: boolean
  revealFrame: number
}

function syncBaseHeight(tracker: ViewportTracker, width: number, height: number, zoomed: boolean) {
  if (Math.abs(width - tracker.lastWidth) > 50) {
    tracker.lastWidth = width
    tracker.baseHeight = height
  } else if (!zoomed && height > tracker.baseHeight) {
    tracker.baseHeight = height
  }
}

function setKeyboardAttribute(root: HTMLElement, open: boolean) {
  if (open) {
    root.dataset.keyboard = 'open'
  } else {
    delete root.dataset.keyboard
  }
}

function readViewport(viewport: VisualViewport | null) {
  if (!viewport) {
    return { width: window.innerWidth, height: window.innerHeight, offsetTop: 0, zoomed: false }
  }
  return {
    width: Math.round(viewport.width),
    height: viewport.height,
    offsetTop: viewport.offsetTop,
    zoomed: viewport.scale > 1.01,
  }
}

function scheduleReveal(tracker: ViewportTracker, height: number) {
  if (tracker.revealFrame) cancelAnimationFrame(tracker.revealFrame)
  tracker.revealFrame = requestAnimationFrame(() => {
    tracker.revealFrame = 0
    revealInInnerScroller(document.activeElement, height)
  })
}

function syncVisualViewport(
  root: HTMLElement,
  viewport: VisualViewport | null,
  tracker: ViewportTracker,
) {
  const { width, height, offsetTop: initialOffsetTop, zoomed } = readViewport(viewport)

  syncBaseHeight(tracker, width, height, zoomed)
  if (!zoomed && (initialOffsetTop > 0 || window.scrollY > 0)) {
    window.scrollTo(0, 0)
  }

  const offsetTop = viewport ? viewport.offsetTop : 0
  const keyboardOpen = !zoomed && tracker.baseHeight - height > KEYBOARD_HEIGHT_DELTA_PX
  root.style.setProperty('--visual-viewport-height', `${height}px`)
  root.style.setProperty('--visual-viewport-offset-top', `${offsetTop}px`)
  setKeyboardAttribute(root, keyboardOpen)

  if (keyboardOpen && !tracker.wasKeyboardOpen) {
    scheduleReveal(tracker, height)
  }
  tracker.wasKeyboardOpen = keyboardOpen
}

export function Shell(props: ShellProps) {
  useEffect(() => {
    const root = document.documentElement
    const viewport = window.visualViewport
    const tracker: ViewportTracker = {
      lastWidth: Math.round(viewport?.width ?? window.innerWidth),
      baseHeight: viewport?.height ?? window.innerHeight,
      wasKeyboardOpen: false,
      revealFrame: 0,
    }
    const updateViewport = () => syncVisualViewport(root, viewport, tracker)

    updateViewport()
    window.addEventListener('resize', updateViewport)
    viewport?.addEventListener('resize', updateViewport)
    viewport?.addEventListener('scroll', updateViewport)
    const teardownIOSLock = isTouchIOS() ? setupIOSFocusLock() : undefined

    return () => {
      if (tracker.revealFrame) cancelAnimationFrame(tracker.revealFrame)
      teardownIOSLock?.()
      window.removeEventListener('resize', updateViewport)
      viewport?.removeEventListener('resize', updateViewport)
      viewport?.removeEventListener('scroll', updateViewport)
      root.style.removeProperty('--visual-viewport-height')
      root.style.removeProperty('--visual-viewport-offset-top')
      delete root.dataset.keyboard
    }
  }, [])

  return (
    <ShellMachinesProvider>
      <div className="app-shell flex">
        {props.children}
        <UnauthorizedRedirect />
      </div>
    </ShellMachinesProvider>
  )
}
