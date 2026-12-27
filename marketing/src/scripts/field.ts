interface Group {
  readonly count: number
  readonly woke: boolean
  readonly label: HTMLElement
}

interface Dot {
  readonly group: number
  /** Where it starts, as a share of the stage. */
  readonly from: readonly [number, number]
  /** Its place in its group, in dots from the middle. */
  readonly seat: readonly [number, number]
  readonly late: number
}

interface Stage {
  readonly gather: number
  readonly settle: number
  /** Between two dots of a group, in pixels. */
  readonly gap: number
  readonly seats: ReadonlyArray<readonly [number, number]>
}

const GOLDEN = Math.PI * (3 - Math.sqrt(5))
const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2)
const between = (t: number, from: number, to: number) =>
  Math.min(Math.max((t - from) / (to - from), 0), 1)

/** The same scatter on every visit. */
function scatter(seed: number) {
  let state = seed
  return () => {
    state = (state * 16807) % 2147483647
    return state / 2147483647
  }
}

const WIDE = [
  [0.13, 0.5],
  [0.36, 0.5],
  [0.53, 0.5],
  [0.68, 0.5],
  [0.86, 0.5],
] as const
const NARROW = [
  [0.28, 0.38],
  [0.75, 0.38],
  [0.2, 0.68],
  [0.5, 0.68],
  [0.8, 0.68],
] as const

/** Every message as a dot: scattered, then in its channel, then only what woke Blob-1 stays lit. */
export function startField(section: HTMLElement, canvas: HTMLCanvasElement, labels: HTMLElement[]) {
  const brush = canvas.getContext('2d')
  if (brush === null) return
  const heads = [...section.querySelectorAll<HTMLElement>('[data-step]')]
  const groups: Group[] = labels.map(label => ({
    count: Number(label.dataset['count']),
    woke: label.dataset['woke'] !== undefined,
    label,
  }))
  const random = scatter(11)
  const dots: Dot[] = groups.flatMap(({ count }, group) =>
    Array.from({ length: count }, (_, i): Dot => {
      const far = Math.sqrt(i + 0.5)
      return {
        group,
        from: [random(), 0.18 + random() * 0.78],
        seat: [Math.cos(i * GOLDEN) * far, Math.sin(i * GOLDEN) * far],
        late: random(),
      }
    }),
  )
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches
  let width = 0
  let height = 0
  let queued = false

  /** How far the page has gone: `gather` into channels, then `settle` on what woke Blob-1. */
  const progress = () => {
    const box = section.getBoundingClientRect()
    const p = still ? 1 : between(-box.top / (box.height - height), 0, 1)
    const step = p < 0.36 ? 0 : p < 0.7 ? 1 : 2
    return { gather: between(p, 0.1, 0.52), settle: ease(between(p, 0.62, 0.84)), step }
  }

  const drawDot = (dot: Dot, at: Stage) => {
    const { gather, settle, gap } = at
    const woke = groups[dot.group]?.woke ?? false
    const [sx, sy] = at.seats[dot.group] ?? [0.5, 0.5]
    const go = ease(between(gather, dot.late * 0.45, 0.55 + dot.late * 0.45))
    const spread = gap * (woke ? 1 + settle * 0.12 : 1 - settle * 0.3)
    const x = dot.from[0] * width * (1 - go) + (sx * width + dot.seat[0] * spread) * go
    const y = dot.from[1] * height * (1 - go) + (sy * height + dot.seat[1] * spread) * go
    brush.globalAlpha = woke ? 1 : 1 - settle * 0.45
    brush.fillStyle = '#b9bac4'
    brush.beginPath()
    brush.arc(x, y, gap * 0.36 * (woke ? 1 + settle * 0.25 : 1 - settle * 0.35), 0, Math.PI * 2)
    brush.fill()
    if (!woke) return
    brush.globalAlpha = settle
    brush.fillStyle = '#5e6ad2'
    brush.fill()
  }

  const placeLabel = ({ count, woke, label }: Group, index: number, at: Stage) => {
    const [sx, sy] = at.seats[index] ?? [0.5, 0.5]
    const below = Math.sqrt(count) * at.gap * 1.12 + 14
    label.style.transform = `translate(${sx * width}px, ${sy * height + below}px) translateX(-50%)`
    label.style.opacity = String(between(at.gather, 0.8, 1) * (woke ? 1 : 1 - at.settle * 0.5))
    label.classList.toggle('lit', woke && at.settle > 0.5)
  }

  const draw = () => {
    queued = false
    const { gather, settle, step } = progress()
    const wide = width > 760
    const gap = wide ? Math.min(width / 98, 15) : width / 50
    const at = { gather, settle, gap, seats: wide ? WIDE : NARROW }
    brush.clearRect(0, 0, width, height)
    for (const dot of dots) drawDot(dot, at)
    groups.forEach((group, i) => placeLabel(group, i, at))
    heads.forEach((head, i) => head.classList.toggle('shown', i === step))
  }

  const queue = () => {
    if (queued) return
    queued = true
    requestAnimationFrame(draw)
  }

  const measure = () => {
    const ratio = Math.min(devicePixelRatio, 2)
    width = canvas.clientWidth
    height = canvas.clientHeight
    canvas.width = width * ratio
    canvas.height = height * ratio
    brush.setTransform(ratio, 0, 0, ratio, 0, 0)
    queue()
  }

  measure()
  addEventListener('resize', measure)
  if (!still) addEventListener('scroll', queue, { passive: true })
}
