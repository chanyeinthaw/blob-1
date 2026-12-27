/** How far below its middle a sheet's edge hangs at the sides, as a share of the screen's width. */
const BEND = 0.2

/** The sheet's outline: its top bends by `bend` pixels, up in the middle or, below zero, down. */
function outline(width: number, height: number, bend: number): string {
  const side = Math.max(bend, 0)
  const middle = Math.max(-bend, 0)
  return `path('M0 ${side.toFixed(1)}Q${width / 2} ${(2 * middle - side).toFixed(1)} ${width} ${side.toFixed(1)}V${height}H0Z')`
}

/**
 * Sheets that rise like something liquid. The top edge is round on the way up, flattens as it
 * lands and swings with the speed of the scroll, while the sheet below sinks back. Nothing is
 * drawn once the edge is at rest.
 */
export function startSheets(sheets: ReadonlyArray<HTMLElement>) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  let swing = 0
  let speed = 0
  let scrolled = scrollY
  let frame = 0
  let last = 0

  const draw = () => {
    const tall = innerHeight
    const risen = sheets.map(sheet => {
      const { top } = sheet.getBoundingClientRect()
      return Math.min(Math.max(1 - top / tall, 0), 1)
    })
    sheets.forEach((sheet, i) => {
      const up = risen[i] ?? 0
      const width = sheet.clientWidth
      // Only an edge on its way can swing: one that has landed is off the screen's top.
      const loose = Math.min(up * 4, (1 - up) * 4, 1)
      const bend = Math.min(width * BEND, 240) * (1 - up) ** 1.4 + swing * loose
      sheet.style.clipPath = up === 1 ? 'none' : outline(width, sheet.offsetHeight, bend)
      sheet.style.setProperty('--rise', String(1 - up))
      sheet.style.setProperty('--sunk', String(risen[i + 1] ?? 0))
    })
  }

  const step = (now: number) => {
    const t = Math.min((now - last) / 16.7, 2)
    last = now
    const moved = scrollY - scrolled
    scrolled = scrollY
    speed = (speed + (moved * 0.16 - swing * 0.05) * t) * 0.87 ** t
    swing = Math.min(Math.max(swing + speed * t, -110), 110)
    draw()
    const rests = moved === 0 && Math.abs(speed) < 0.05 && Math.abs(swing) < 0.2
    if (rests) swing = 0
    frame = rests ? 0 : requestAnimationFrame(step)
  }

  const wake = () => {
    if (frame !== 0) return
    last = performance.now()
    frame = requestAnimationFrame(step)
  }

  draw()
  addEventListener('scroll', wake, { passive: true })
  addEventListener('resize', draw)
}
