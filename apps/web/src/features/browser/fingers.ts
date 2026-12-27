/** Tells taps, slides and pinches apart. */

export type Point = { readonly x: number; readonly y: number }

/** What fingers do, depending on whether they touch the page or move a pointer. */
export interface Hands {
  readonly pinch: (by: number, from: Point, to: Point) => void
  /** Two fingers that move together. Without it that is a part of the pinch. */
  readonly slide: ((from: Point, to: Point) => void) | null
  readonly move: (dx: number, dy: number, from: Point, isDragging: boolean) => void
  /** A finger that slides right after a tap. */
  readonly drag: (() => void) | null
  readonly drop: () => void
  readonly tap: (p: Point, count: number) => void
  /** Whether what one finger pushed goes on for a while. */
  readonly glides: boolean
}

interface Options {
  readonly hands: () => Hands
  /** Whether something else than the page is touched. */
  readonly isOther: (target: EventTarget | null) => boolean
  readonly signal: AbortSignal
}

/** Two fingers: how far apart they are, where, and what they do. */
interface Pair {
  readonly gap: number
  readonly mid: Point
  readonly does: 'pinch' | 'slide' | null
}

const SECOND_TAP_MS = 280
const LONG_TAP_MS = 800
/** How far a finger may shake in a tap. */
const SHAKE = 10
/** How far one that is gone within `QUICK_MS` may slip and still have tapped. */
const SLIP = 14
const QUICK_MS = 200
const pointOf = (t: Touch): Point => ({ x: t.clientX, y: t.clientY })
const middle = (a: Touch, b: Touch): Point => ({
  x: (a.clientX + b.clientX) / 2,
  y: (a.clientY + b.clientY) / 2,
})
const apart = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

export function followFingers(area: HTMLElement, { hands, isOther, signal }: Options): void {
  let start: Point = { x: 0, y: 0 }
  let last = start
  let began = 0
  let lastAt = 0
  let lastTap = Number.NEGATIVE_INFINITY
  let most = 0
  let hasMoved = false
  let isDragging = false
  let speed: Point = { x: 0, y: 0 }
  let glide = 0
  let pair: Pair = {
    gap: 1,
    mid: start,
    does: null,
  }

  const glideOn = () => {
    const step = () => {
      speed = { x: speed.x * 0.95, y: speed.y * 0.95 }
      if (Math.hypot(speed.x, speed.y) < 0.3) return
      hands().move(speed.x, speed.y, start, false)
      glide = requestAnimationFrame(step)
    }
    glide = requestAnimationFrame(step)
  }

  const moveTwo = (a: Touch, b: Touch) => {
    const mid = middle(a, b)
    const gap = Math.max(1, apart(pointOf(a), pointOf(b)))
    const { slide, pinch } = hands()
    if (pair.does === null) {
      // The first thing two fingers do decides, so that a scroll never wobbles the zoom.
      if (Math.abs(gap - pair.gap) > 12) pair = { gap, mid, does: 'pinch' }
      else if (apart(mid, pair.mid) > SHAKE) pair = { gap, mid, does: slide ? 'slide' : 'pinch' }
      return
    }
    if (pair.does === 'slide') slide?.(pair.mid, mid)
    else pinch(gap / pair.gap, pair.mid, mid)
    pair = { ...pair, gap, mid }
  }

  const moveOne = (now: Point, time: number) => {
    if (!hasMoved && apart(now, start) < SHAKE) return
    const { drag, move } = hands()
    if (!hasMoved && drag !== null && began - lastTap < SECOND_TAP_MS) {
      isDragging = true
      drag()
    }
    hasMoved = true
    const dx = now.x - last.x
    const dy = now.y - last.y
    const passed = Math.max(1, time - lastAt)
    speed = { x: (dx * 16) / passed, y: (dy * 16) / passed }
    move(dx, dy, start, isDragging)
    last = now
    lastAt = time
  }

  const lift = (time: number) => {
    const { drop, tap, glides } = hands()
    if (isDragging) {
      isDragging = false
      drop()
      return
    }
    if (most !== 1) return
    if (hasMoved && (time - began > QUICK_MS || apart(last, start) > SLIP)) {
      if (glides && time - lastAt < 60) glideOn()
      return
    }
    if (time - began > LONG_TAP_MS) return
    const isSecond = time - lastTap < SECOND_TAP_MS
    lastTap = isSecond ? Number.NEGATIVE_INFINITY : time
    tap(start, isSecond ? 2 : 1)
  }

  const listen = (name: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel') =>
    area.addEventListener(
      name,
      e => {
        if (isOther(e.target)) return
        // Without this Safari scrolls and zooms the app itself.
        e.preventDefault()
        const [a, b] = e.touches
        if (a === undefined) {
          lift(e.timeStamp)
          most = 0
        } else if (name === 'touchstart') {
          cancelAnimationFrame(glide)
          most = Math.max(most, e.touches.length)
          if (b !== undefined) {
            pair = {
              gap: Math.max(1, apart(pointOf(a), pointOf(b))),
              mid: middle(a, b),
              does: null,
            }
            return
          }
          start = last = pointOf(a)
          began = lastAt = e.timeStamp
          hasMoved = false
        } else if (name === 'touchmove') {
          if (b !== undefined) moveTwo(a, b)
          else if (most === 1) moveOne(pointOf(a), e.timeStamp)
        }
      },
      { signal, passive: false },
    )
  for (const name of ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const) listen(name)
}
