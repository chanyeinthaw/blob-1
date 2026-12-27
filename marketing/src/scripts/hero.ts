import { TURN, curve, outline } from './shape'

const POINTS = 72

/**
 * Cuts the hero's inverted copy to the blob's shape. The blob leans to the pointer and its edge
 * reaches for it. Nothing is drawn once it is at rest.
 */
export function startHero(hero: HTMLElement, ink: HTMLElement) {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches
  const base = outline(POINTS)
  const reach = base.map(() => ({ at: 0, speed: 0 }))
  const body = { x: 0, y: 0, vx: 0, vy: 0, size: still ? 1 : 0.2, vs: 0 }
  let home = { x: 0, y: 0, r: 0 }
  let pointer: { x: number; y: number } | null = null
  let frame = 0
  let last = 0

  const measure = () => {
    const { width, height } = hero.getBoundingClientRect()
    const wide = width > 760
    home = wide
      ? { x: width * 0.7, y: height * 0.5, r: Math.min(width * 0.155, height * 0.25) }
      : { x: width * 0.5, y: height * 0.35, r: width * 0.26 }
  }

  const draw = () => {
    const ring = base.map((radius, i) => {
      const turn = (i / POINTS) * TURN
      const r = home.r * body.size * (radius + (reach[i]?.at ?? 0))
      return [home.x + body.x + Math.cos(turn) * r, home.y + body.y + Math.sin(turn) * r] as const
    })
    ink.style.clipPath = `path('${curve(ring)}')`
  }

  const step = (now: number) => {
    const t = Math.min((now - last) / 16.7, 2)
    last = now
    const dx = pointer ? pointer.x - home.x : 0
    const dy = pointer ? pointer.y - home.y : 0
    body.vx = (body.vx + (dx * 0.34 - body.x) * 0.012 * t) * 0.88 ** t
    body.vy = (body.vy + (dy * 0.34 - body.y) * 0.012 * t) * 0.88 ** t
    body.vs = (body.vs + (1 - body.size) * 0.03 * t) * 0.84 ** t
    body.x += body.vx * t
    body.y += body.vy * t
    body.size += body.vs * t

    const px = dx - body.x
    const py = dy - body.y
    const toward = Math.atan2(py, px)
    const pull = pointer ? Math.min(Math.hypot(px, py) / home.r, 1.4) * 0.2 : 0
    let moving = Math.abs(body.vx) + Math.abs(body.vy) + Math.abs(body.vs) * 100
    reach.forEach((point, i) => {
      const apart = Math.cos((i / POINTS) * TURN - toward)
      const goal = pull * (Math.max(apart, 0) ** 3 - 0.18)
      const before = reach[(i + POINTS - 1) % POINTS]?.at ?? 0
      const after = reach[(i + 1) % POINTS]?.at ?? 0
      const force = (goal - point.at) * 0.03 + (before + after - 2 * point.at) * 0.08
      point.speed = (point.speed + force * t) * 0.9 ** t
      moving += Math.abs(point.speed) * 20
    })
    for (const point of reach) point.at += point.speed * t
    draw()
    frame = moving > 0.04 ? requestAnimationFrame(step) : 0
  }

  const wake = () => {
    if (still || frame !== 0) return
    last = performance.now()
    frame = requestAnimationFrame(step)
  }

  measure()
  draw()
  ink.hidden = false
  wake()
  addEventListener('resize', () => {
    measure()
    draw()
  })
  if (still) return
  hero.addEventListener('pointermove', event => {
    const box = hero.getBoundingClientRect()
    pointer = { x: event.clientX - box.left, y: event.clientY - box.top }
    wake()
  })
  hero.addEventListener('pointerleave', () => {
    pointer = null
    wake()
  })
}
