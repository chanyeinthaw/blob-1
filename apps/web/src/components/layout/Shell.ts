import { Api } from '@blob-1/client/api'
import { getDesktopBridge } from '@blob-1/client/serverUrl'
import { Session } from '@blob-1/client/session'
import { DesktopWebUpdateState } from '@blob-1/contracts'
import { Effect, Queue, Schema, Stream } from 'effect'
import { KeyValueStore } from 'effect/persistence'
import { Command, Mount, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
import { TipButton } from '~/components/ui/TipButton'
import { clearPersistedQueries } from '~/lib/queries'
import { clearSignedIn } from '~/lib/session'
import { AppNavigation } from '~/routes'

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

function updateViewportTracker(
  tracker: ViewportTracker,
  width: number,
  height: number,
  zoomed: boolean,
) {
  if (Math.abs(width - tracker.lastWidth) > 50) {
    tracker.lastWidth = width
    tracker.baseHeight = height
  } else if (!zoomed && height > tracker.baseHeight) {
    tracker.baseHeight = height
  }
}

function scheduleActiveReveal(tracker: ViewportTracker, height: number) {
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
  updateViewportTracker(tracker, width, height, zoomed)

  if (!zoomed && (initialOffsetTop > 0 || window.scrollY > 0)) {
    window.scrollTo(0, 0)
  }

  const offsetTop = viewport ? viewport.offsetTop : 0
  const keyboardOpen = !zoomed && tracker.baseHeight - height > KEYBOARD_HEIGHT_DELTA_PX
  root.style.setProperty('--visual-viewport-height', `${height}px`)
  root.style.setProperty('--visual-viewport-offset-top', `${offsetTop}px`)
  if (keyboardOpen) {
    root.dataset.keyboard = 'open'
  } else {
    delete root.dataset.keyboard
  }

  if (keyboardOpen && !tracker.wasKeyboardOpen) {
    scheduleActiveReveal(tracker, height)
  }
  tracker.wasKeyboardOpen = keyboardOpen
}

export const AttachViewportShell = Mount.makeStream(
  'AttachViewportShell',
  {},
  (_node: HTMLElement) =>
    Stream.unwrap(
      Effect.acquireRelease(
        Effect.sync(() => {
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
          return { root, viewport, tracker, updateViewport, teardownIOSLock }
        }),
        ({ root, viewport, tracker, updateViewport, teardownIOSLock }) =>
          Effect.sync(() => {
            if (tracker.revealFrame) cancelAnimationFrame(tracker.revealFrame)
            teardownIOSLock?.()
            window.removeEventListener('resize', updateViewport)
            viewport?.removeEventListener('resize', updateViewport)
            viewport?.removeEventListener('scroll', updateViewport)
            root.style.removeProperty('--visual-viewport-height')
            root.style.removeProperty('--visual-viewport-offset-top')
            delete root.dataset.keyboard
          }),
      ).pipe(Effect.as(Stream.never)),
    ),
)

const SignOutMessage = UiSchema.TaggedEnum({
  Confirmed: {},
  Succeeded: {},
  Failed: {},
})

export class PerformSignOut extends Command.Service<PerformSignOut>()('session/PerformSignOut', {
  success: SignOutMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const session = yield* Session
      const kvs = yield* KeyValueStore.KeyValueStore
      return () =>
        session.signOut.pipe(
          Effect.matchEffect({
            onSuccess: () =>
              Effect.gen(function* () {
                yield* api.disconnect
                yield* clearPersistedQueries.pipe(
                  Effect.provideService(KeyValueStore.KeyValueStore, kvs),
                )
                clearSignedIn()
                return SignOutMessage.Succeeded()
              }),
            onFailure: () => Effect.succeed(SignOutMessage.Failed()),
          }),
        )
    }),
  )
}

export const SignOutButton = Html.component({
  name: 'SignOutButton',
  props: Schema.Struct({
    row: Schema.optional(Schema.Boolean),
  }),
  model: Schema.Null,
  message: SignOutMessage,
}).make({
  init: () => null,
  update: {
    Confirmed: $ => $.run(PerformSignOut.make()),
    Succeeded: $ => $.run(AppNavigation.Login.replace().pipe(Command.asNoop)),
    Failed: $ => $.model,
  },
  view: h =>
    h.props.row === true
      ? ConfirmDialog(h, {
          props: {
            title: 'Sign out?',
            confirmLabel: 'Sign out',
            confirmVariant: 'default',
            triggerLabel: 'Sign out',
            triggerVariant: 'ghost',
            triggerSize: 'default',
            icon: 'logout',
            iconClassName: 'size-[18px] shrink-0',
            triggerClassName:
              'h-11 w-full justify-start gap-3 rounded-[10px] px-3 text-[16px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground md:hidden',
          },
          onEmit: { Confirmed: () => SignOutMessage.Confirmed() },
        })
      : ConfirmDialog(h, {
          props: {
            title: 'Sign out?',
            confirmLabel: 'Sign out',
            confirmVariant: 'default',
            triggerAriaLabel: 'Sign out',
            triggerVariant: 'ghost',
            triggerSize: 'icon',
            icon: 'logout',
            iconClassName: 'size-3.5',
            triggerClassName:
              'size-8 rounded-[8px] text-muted-foreground hover:bg-accent hover:text-foreground md:size-8',
            tooltip: 'Sign out',
            tooltipSide: 'right',
            tooltipSideOffset: 12,
          },
          onEmit: { Confirmed: () => SignOutMessage.Confirmed() },
        }),
})

const DesktopUpdateMessage = UiSchema.TaggedEnum({
  StateChanged: { state: DesktopWebUpdateState },
  Clicked: {},
})

const ApplyDesktopWebUpdate = Command.make('desktop/ApplyWebUpdate', {}, () =>
  Effect.sync(() => {
    void getDesktopBridge()?.applyWebUpdate()
  }),
)

const desktopWebUpdateSubscription = Subscription.make(
  'desktop-web-update',
  Stream.callback<typeof DesktopUpdateMessage.Type>(
    Effect.fnUntraced(function* (queue) {
      const desktop = getDesktopBridge()
      if (!desktop) return
      const unsub = desktop.onWebUpdateState(state => {
        Queue.offerUnsafe(queue, DesktopUpdateMessage.StateChanged({ state }))
      })
      void desktop
        .getWebUpdateState()
        .then(state => {
          Queue.offerUnsafe(queue, DesktopUpdateMessage.StateChanged({ state }))
        })
        .catch(() => {})
      yield* Effect.addFinalizer(() => Effect.sync(unsub))
    }),
  ),
)

function updateTooltip(state: DesktopWebUpdateState): string {
  switch (state.status) {
    case 'available':
      return state.version && state.version !== '0.0.0'
        ? `Update available (v${state.version})`
        : 'Update available'
    case 'updating':
      return 'Updating…'
    case 'desktop-required':
      return state.version && state.version !== '0.0.0'
        ? `Desktop update required (v${state.version})`
        : 'Desktop update required'
    case 'error':
      return 'Update failed — click to retry'
    case 'idle':
      return ''
  }
}

function updateButtonClass(status: DesktopWebUpdateState['status']): string {
  if (status === 'updating') {
    return 'size-8 rounded-[8px] text-muted-foreground opacity-60 md:size-8'
  }
  if (status === 'error') {
    return 'size-8 rounded-[8px] text-destructive hover:bg-accent md:size-8'
  }
  return 'size-8 rounded-[8px] bg-primary/12 text-primary hover:bg-primary/20 hover:text-primary md:size-8'
}

export const DesktopUpdateButton = Html.component({
  name: 'DesktopUpdateButton',
  props: Schema.Struct({}),
  model: DesktopWebUpdateState,
  message: DesktopUpdateMessage,
}).make({
  init: (): DesktopWebUpdateState => ({ status: 'idle' }),
  subscriptions: () => (getDesktopBridge() !== null ? [desktopWebUpdateSubscription] : []),
  update: {
    StateChanged: (_$, { state }) => state,
    Clicked: $ => $.run(ApplyDesktopWebUpdate.make().pipe(Command.asNoop)),
  },
  view: (h, model) => {
    if (model.status === 'idle') return h.div.class('hidden')
    const tip = updateTooltip(model)
    return TipButton(h, {
      key: 'desktop-update-btn',
      props: {
        tip,
        ariaLabel: tip,
        icon: 'download',
        variant: 'ghost',
        size: 'icon',
        iconClassName: 'size-3.5',
        className: updateButtonClass(model.status),
        disabled: model.status === 'updating',
        side: 'right',
        sideOffset: 12,
      },
      onEmit: { Clicked: () => DesktopUpdateMessage.Clicked() },
    })
  },
})
