import { TURN, outline, trace } from './shape'

const POINTS = 40
const DEPTH = 5
/** A blob's size by level, from all the messages to a single one. */
const SIZES = { wide: [166, 130, 98, 68, 50, 37], narrow: [138, 100, 80, 48, 35, 24] }
/** Its size while it is read. Those that rest this large always show their words. */
const READING = { wide: [166, 130, 98, 96, 92, 88], narrow: [138, 100, 80, 84, 84, 82] }
/** What divides by itself at first, to show that they do. */
const OPENING = [
  '0.0',
  '1.0',
  '1.1',
  '2.1',
  '2.2',
  '3.2',
  '2.0',
  '3.5',
  '3.1',
  '4.5',
  '4.10',
  '3.0',
]
const BLUE = [94, 106, 210] as const
const INK = [23, 23, 28] as const
const PALE = [207, 211, 245] as const

interface Cell {
  readonly level: number
  readonly index: number
  readonly button: HTMLButtonElement
  readonly spin: number
  /** Its size while it is read. */
  read: number
  x: number
  y: number
  vx: number
  vy: number
  /** Its size now, which grows or shrinks to `full`. */
  r: number
  full: number
  /** From 0, just made, to 1: how much of its own colour and words it shows. */
  age: number
  /** How far it is pinched in the middle, as if about to divide. */
  pinch: number
  /** Being read: it has swollen, and the others make room. */
  hover: boolean
  /** The cell it is melting into, when it is folding. */
  into: string | null
}

const keyOf = (level: number, index: number) => `${level}.${index}`
const isUnder = (cell: Cell, level: number, index: number) =>
  cell.level >= level && cell.index >> (cell.level - level) === index

/**
 * The memory as cells: opening one divides it into the two lines under it, and folding melts them
 * back together. Runs only while something moves.
 */
export function startMemory(stage: HTMLElement, fold: HTMLButtonElement, open: HTMLButtonElement) {
  const canvas = stage.querySelector('canvas')
  const brush = canvas?.getContext('2d')
  if (!canvas || !brush) return
  const buttons = new Map(
    [...stage.querySelectorAll<HTMLButtonElement>('button')].map(button => [
      button.dataset['key'] ?? '',
      button,
    ]),
  )
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches
  const edge = outline(POINTS)
  let cells: Cell[] = []
  let width = 0
  let height = 0
  let frame = 0
  let last = 0
  let calm = 0
  /** Keys of the cells still to divide by themselves, and the time between two. */
  let opening: string[] = []
  let pace = 240
  let held: { cell: Cell; x: number; y: number; moved: boolean } | null = null

  const isNarrow = () => width < 760
  const pick = (sizes: typeof SIZES, level: number) => {
    const size = (isNarrow() ? sizes.narrow : sizes.wide)[level] ?? 40
    return isNarrow() ? size : size * Math.min(Math.max(width / 1280, 0.88), 1.1)
  }
  const sizeOf = (level: number) => pick(SIZES, level)

  /** Where a cell wants to be: along the page in the order things were said. */
  const homeOf = ({ level, index }: Cell) => {
    const along = (index + 0.5) / 2 ** level
    // Spread evenly over the other way, without a pattern to see.
    const spread = [0, 0.16, 0.42, 0.62, 0.74, 0.8][level] ?? 0.8
    const loose = Math.abs(Math.sin(index * 12.9898 + level * 4.1) * 43.7) % 1
    const across = 0.5 + (((index * 0.618 + loose * 0.24 + 0.13) % 1) - 0.5) * spread
    return isNarrow()
      ? { x: width * across, y: height * (0.03 + along * 0.94) }
      : { x: width * (0.03 + along * 0.94), y: height * across }
  }

  const add = (level: number, index: number, from: { x: number; y: number; r: number }) => {
    const button = buttons.get(keyOf(level, index))
    if (!button) return null
    const cell: Cell = {
      level,
      index,
      button,
      spin: Math.round((index * 7 + level * 11) % POINTS),
      x: from.x,
      y: from.y,
      vx: 0,
      vy: 0,
      r: from.r,
      full: sizeOf(level),
      read: pick(READING, level),
      age: 0,
      pinch: 0,
      hover: false,
      into: null,
    }
    button.hidden = false
    cells.push(cell)
    return cell
  }

  const drop = (gone: ReadonlyArray<Cell>) => {
    for (const cell of gone) cell.button.hidden = true
    cells = cells.filter(cell => !gone.includes(cell))
  }

  const wake = () => {
    calm = 0
    fold.disabled = cells.length < 2
    open.disabled = cells.every(cell => cell.level === DEPTH)
    if (still) {
      for (let i = 0; i < 400; i++) move(1)
      draw()
    } else if (frame === 0) {
      last = performance.now()
      frame = requestAnimationFrame(step)
    }
  }

  const divide = (cell: Cell) => {
    if (cell.level === DEPTH || cell.into !== null) return
    const [dx, dy] = isNarrow() ? [0, 1] : [1, 0]
    const from = (way: number) => ({
      x: cell.x + dx * way * cell.r * 0.34,
      y: cell.y + dy * way * cell.r * 0.34,
      r: cell.r * 0.74,
    })
    drop([cell])
    add(cell.level + 1, cell.index * 2, from(-1))
    add(cell.level + 1, cell.index * 2 + 1, from(1))
    wake()
  }

  const siblingOf = (cell: Cell) => cell.index ^ 1

  /** Folds everything under a line back into it. */
  const meltInto = (level: number, index: number) => {
    const under = cells.filter(cell => isUnder(cell, level, index))
    if (under.length < 2) return
    for (const cell of under) cell.into = keyOf(level, index)
    wake()
  }

  /** Makes the line whose parts have met. */
  const join = () => {
    for (const key of new Set(cells.map(cell => cell.into))) {
      if (key === null) continue
      const parts = cells.filter(cell => cell.into === key)
      const x = parts.reduce((sum, cell) => sum + cell.x, 0) / parts.length
      const y = parts.reduce((sum, cell) => sum + cell.y, 0) / parts.length
      if (parts.some(cell => Math.hypot(cell.x - x, cell.y - y) > cell.r * 0.45)) continue
      const [level = 0, index = 0] = key.split('.').map(Number)
      const r = Math.min(Math.hypot(...parts.map(cell => cell.r)), sizeOf(level) * 1.08)
      drop(parts)
      add(level, index, { x, y, r })
      fold.disabled = cells.length < 2
    }
  }

  /** Where a cell is heading: to the ones it melts with, nowhere while it is read, or home. */
  const goalOf = (cell: Cell) => {
    if (cell.into === null) return cell.hover ? cell : homeOf(cell)
    const parts = cells.filter(other => other.into === cell.into)
    return {
      x: parts.reduce((sum, other) => sum + other.x, 0) / parts.length,
      y: parts.reduce((sum, other) => sum + other.y, 0) / parts.length,
    }
  }

  const pull = (cell: Cell, t: number) => {
    if (held?.moved && held.cell === cell) {
      cell.vx = (held.x - cell.x) * 0.3
      cell.vy = (held.y - cell.y) * 0.3
      return
    }
    const goal = goalOf(cell)
    // New halves set off slowly, so the division can be seen.
    const force = cell.into === null ? 0.0008 + 0.0032 * cell.age ** 2 : 0.022
    cell.vx = (cell.vx + (goal.x - cell.x) * force * t) * 0.86 ** t
    cell.vy = (cell.vy + (goal.y - cell.y) * force * t) * 0.86 ** t
  }

  /** Whether two cells may overlap: those that melt together, and a half brought to its other. */
  const mayMeet = (a: Cell, b: Cell) => {
    if (a.into !== null && a.into === b.into) return true
    const isHeld = held?.moved === true && (held.cell === a || held.cell === b)
    return isHeld && areHalves(a, b)
  }

  /** Two cells take their own room, softly, so new halves stay joined for a moment. */
  const part = (a: Cell, b: Cell, t: number) => {
    if (mayMeet(a, b)) return
    const dx = b.x - a.x || 0.1
    const dy = b.y - a.y || 0.1
    const far = Math.hypot(dx, dy)
    const over = a.r + b.r + 6 - far
    if (over <= 0) return
    const push = (over * (0.003 + 0.032 * Math.min(a.age, b.age) ** 2) * t) / far
    const [forA, forB] = a.hover ? [0, 2] : b.hover ? [2, 0] : [1, 1]
    a.vx -= dx * push * forA
    a.vy -= dy * push * forA
    b.vx += dx * push * forB
    b.vy += dy * push * forB
  }

  const areHalves = (a: Cell, b: Cell) => a.level === b.level && a.index === siblingOf(b)

  /** Moves and grows one cell, and says how busy it was. */
  const advance = (cell: Cell, t: number) => {
    const reading = cell.hover && cell.into === null
    const grow = ((reading ? cell.read : cell.full) - cell.r) * 0.11 * t
    const pinch = ((cell.hover && cell.level < DEPTH ? 1 : 0) - cell.pinch) * 0.14 * t
    const room = cell.r * 1.1
    cell.x = Math.min(Math.max(cell.x + cell.vx * t, room), width - room)
    cell.y = Math.min(Math.max(cell.y + cell.vy * t, room), height - room)
    cell.r += grow
    cell.pinch += pinch
    cell.age = Math.min(cell.age + 0.021 * t, 1)
    return Math.hypot(cell.vx, cell.vy) + Math.abs(grow) + Math.abs(pinch) * 9 + (1 - cell.age)
  }

  const move = (t: number) => {
    for (const cell of cells) pull(cell, t)
    cells.forEach((a, i) => cells.slice(i + 1).forEach(b => part(a, b, t)))
    const speeds = cells.map(cell => advance(cell, t))
    join()
    return Math.max(...speeds)
  }

  const colorOf = ({ level, index, age }: Cell) => {
    const own = level < DEPTH ? BLUE : index % 2 === 0 ? INK : PALE
    const mix = Math.min(Math.max(age * 1.6 - 0.5, 0), 1)
    return `rgb(${BLUE.map((c, i) => Math.round(c + ((own[i] ?? c) - c) * mix)).join(' ')})`
  }

  const drawCell = (cell: Cell) => {
    const speed = Math.min(Math.hypot(cell.vx, cell.vy) / 60, 0.22)
    const heading = Math.atan2(cell.vy, cell.vx)
    const across = isNarrow() ? Math.PI / 2 : 0
    const ring = edge.map((_, i) => {
      const turn = (i / POINTS) * TURN
      const own = 1 + ((edge[(i + cell.spin) % POINTS] ?? 1) - 0.97) * 0.55
      const stretch = 1 + speed * Math.cos(2 * (turn - heading))
      const waist = 1 + cell.pinch * 0.075 * Math.cos(2 * (turn - across))
      const r = cell.r * own * stretch * waist
      return [cell.x + Math.cos(turn) * r, cell.y + Math.sin(turn) * r] as const
    })
    brush.fillStyle = colorOf(cell)
    trace(brush, ring)
    brush.fill()
  }

  /** The neck between two halves that are parting or about to meet. */
  const drawNeck = (a: Cell, b: Cell) => {
    const far = Math.hypot(b.x - a.x, b.y - a.y)
    const joins = a.into !== null || (held?.moved && (held.cell === a || held.cell === b))
    const bond = joins ? 1 : 1 - Math.min(a.age, b.age) ** 3
    const reach = (a.r + b.r) * 1.2
    if (far > reach || far < 1 || bond === 0) return
    const thin = Math.min(Math.max((reach - far) / (reach * 0.42), 0), 1) * bond
    const turn = Math.atan2(b.y - a.y, b.x - a.x)
    const at = (cell: Cell, way: number, side: number): readonly [number, number] => {
      const gape = 0.32 + thin * 0.75
      const angle = turn + (way > 0 ? 0 : Math.PI) + side * way * gape
      return [cell.x + Math.cos(angle) * cell.r * 0.95, cell.y + Math.sin(angle) * cell.r * 0.95]
    }
    const mx = (a.x + b.x) / 2
    const my = (a.y + b.y) / 2
    const waist = Math.min(a.r, b.r) * thin * 0.9
    const mid = (side: number) =>
      [mx - Math.sin(turn) * waist * side, my + Math.cos(turn) * waist * side] as const
    const blend = brush.createLinearGradient(a.x, a.y, b.x, b.y)
    blend.addColorStop(0.3, colorOf(a))
    blend.addColorStop(0.7, colorOf(b))
    brush.fillStyle = blend
    brush.beginPath()
    brush.moveTo(...at(a, 1, 1))
    brush.quadraticCurveTo(...mid(1), ...at(b, -1, 1))
    brush.lineTo(...at(b, -1, -1))
    brush.quadraticCurveTo(...mid(-1), ...at(a, 1, -1))
    brush.fill()
  }

  const draw = () => {
    brush.clearRect(0, 0, width, height)
    cells.forEach((a, i) => {
      for (const b of cells.slice(i + 1)) {
        if (areHalves(a, b) || (a.into !== null && a.into === b.into)) drawNeck(a, b)
      }
    })
    for (const cell of cells.toSorted((a, b) => Number(a.hover) - Number(b.hover))) {
      drawCell(cell)
      const { style } = cell.button
      style.width = style.height = `${cell.read * 2}px`
      style.transform = `translate(${cell.x - cell.read}px, ${cell.y - cell.read}px) scale(${cell.r / cell.read})`
      style.zIndex = cell.hover ? '1' : ''
      // Words come with the size to read them.
      const legible = Math.min(Math.max((cell.r / cell.read - 0.8) / 0.18, 0), 1)
      const settled = Math.max(cell.age * 1.8 - 0.8, 0)
      style.setProperty('--words', String(cell.into === null ? legible * settled : 0))
    }
  }

  const step = (now: number) => {
    const t = Math.min((now - last) / 16.7, 2)
    last = now
    calm = move(t) < 0.06 && held === null ? calm + 1 : 0
    draw()
    frame = calm < 8 ? requestAnimationFrame(step) : 0
  }

  const measure = () => {
    const ratio = Math.min(devicePixelRatio, 2)
    width = stage.clientWidth
    height = stage.clientHeight
    canvas.width = width * ratio
    canvas.height = height * ratio
    brush.setTransform(ratio, 0, 0, ratio, 0, 0)
    for (const cell of cells) {
      cell.full = sizeOf(cell.level)
      cell.read = pick(READING, cell.level)
    }
    wake()
  }

  const cellOf = (target: EventTarget | null) => cells.find(cell => cell.button === target)
  const spotOf = (event: PointerEvent) => {
    const box = stage.getBoundingClientRect()
    return { x: event.clientX - box.left, y: event.clientY - box.top }
  }

  const listen = (button: HTMLButtonElement) => {
    const hover = (on: boolean) => {
      const cell = cellOf(button)
      if (!cell) return
      cell.hover = on
      wake()
    }
    button.addEventListener('pointerenter', event => {
      if (event.pointerType === 'mouse') hover(true)
    })
    button.addEventListener('pointerleave', event => {
      if (event.pointerType === 'mouse') hover(false)
    })
    button.addEventListener('focus', () => hover(button.matches(':focus-visible')))
    button.addEventListener('blur', () => hover(false))
    button.addEventListener('pointerdown', event => {
      const cell = cellOf(button)
      if (!cell || event.pointerType !== 'mouse' || cell.into !== null) return
      held = { cell, ...spotOf(event), moved: false }
      // Over the others while it is held.
      cells = [...cells.filter(other => other !== cell), cell]
      button.setPointerCapture(event.pointerId)
    })
    button.addEventListener('pointermove', event => {
      if (!held || held.cell.button !== button) return
      const spot = spotOf(event)
      if (!held.moved && Math.hypot(spot.x - held.x, spot.y - held.y) < 6) return
      held = { ...held, ...spot, moved: true }
      wake()
    })
    button.addEventListener('click', event => {
      const cell = cellOf(button)
      const dragged = held?.moved ?? false
      held = null
      if (!cell) return
      opening = []
      if (dragged) return letGo(cell)
      // A finger cannot hover, so its first tap reads and its second opens.
      const byTouch = event instanceof PointerEvent && event.pointerType === 'touch'
      if (byTouch && !cell.hover && cell.read > cell.full) return readOnly(cell)
      divide(cell)
      // From the keyboard, go on with the first half.
      if (event.detail === 0) buttons.get(keyOf(cell.level + 1, cell.index * 2))?.focus()
    })
    button.addEventListener('pointercancel', () => {
      held = null
      wake()
    })
  }

  const readOnly = (cell: Cell) => {
    for (const other of cells) other.hover = other === cell
    wake()
  }

  /** Divides the listed cells one after another. */
  const openNext = () => {
    const key = opening.shift()
    const cell = cells.find(one => keyOf(one.level, one.index) === key)
    if (cell) divide(cell)
    if (opening.length > 0) setTimeout(openNext, still ? 0 : pace)
  }

  /** Two halves dropped on each other fold into the line above them. */
  const letGo = (cell: Cell) => {
    const other = cells.find(one => areHalves(one, cell))
    const meets =
      other && Math.hypot(other.x - cell.x, other.y - cell.y) < (other.r + cell.r) * 0.92
    if (meets) meltInto(cell.level - 1, cell.index >> 1)
    else wake()
  }

  for (const button of buttons.values()) listen(button)
  fold.addEventListener('click', () => {
    opening = []
    meltInto(0, 0)
  })
  open.addEventListener('click', () => {
    const levels = Array.from({ length: DEPTH }, (_, level) => level)
    opening = levels.flatMap(level =>
      Array.from({ length: 2 ** level }, (_, index) => keyOf(level, index)),
    )
    pace = 28
    openNext()
  })
  addEventListener('resize', measure)
  measure()
  const root = add(0, 0, { x: width / 2, y: height / 2, r: sizeOf(0) })
  if (root) root.age = 1
  wake()

  const seen = new IntersectionObserver(
    entries => {
      if (!entries.some(entry => entry.isIntersecting)) return
      seen.disconnect()
      setTimeout(() => {
        if (root && cells[0] !== root) return
        opening = [...OPENING]
        openNext()
      }, 600)
    },
    { threshold: 0.6 },
  )
  seen.observe(stage)
}
