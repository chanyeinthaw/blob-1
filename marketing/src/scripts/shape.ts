import { BLOB } from '../blob'

export const TURN = Math.PI * 2
type Spot = readonly [x: number, y: number]

/** How far the blob's edge is from its middle in `points` directions, as a share of its size. */
export function outline(points: number): number[] {
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', BLOB)
  const length = path.getTotalLength()
  const radii = Array.from({ length: points }, () => 1)
  for (let i = 0; i < 720; i++) {
    const { x, y } = path.getPointAtLength((i / 720) * length)
    const turn = (Math.atan2(y, x) + TURN) % TURN
    radii[Math.round((turn / TURN) * points) % points] = Math.hypot(x, y) / 72
  }
  return radii
}

/** A closed curve through the middles of a ring of points, as SVG path data. */
export function curve(ring: ReadonlyArray<Spot>): string {
  const middle = (i: number) => {
    const [ax, ay] = ring[i % ring.length] ?? [0, 0]
    const [bx, by] = ring[(i + 1) % ring.length] ?? [0, 0]
    return `${((ax + bx) / 2).toFixed(1)} ${((ay + by) / 2).toFixed(1)}`
  }
  const bends = ring.map(([x, y], i) => `Q${x.toFixed(1)} ${y.toFixed(1)} ${middle(i)}`)
  return `M${middle(ring.length - 1)}${bends.join('')}Z`
}

/** The same curve as a path on a canvas, ready to fill. */
export function trace(brush: CanvasRenderingContext2D, ring: ReadonlyArray<Spot>) {
  const middle = (i: number): Spot => {
    const [ax, ay] = ring[i % ring.length] ?? [0, 0]
    const [bx, by] = ring[(i + 1) % ring.length] ?? [0, 0]
    return [(ax + bx) / 2, (ay + by) / 2]
  }
  brush.beginPath()
  brush.moveTo(...middle(ring.length - 1))
  ring.forEach(([x, y], i) => brush.quadraticCurveTo(x, y, ...middle(i)))
}
