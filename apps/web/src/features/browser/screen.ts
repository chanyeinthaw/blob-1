import { wsServerUrl } from '@blob-1/client/serverUrl'
import { Schema } from 'effect'

import { cn } from '~/lib/utils'

import { followFingers, type Hands, type Point } from './fingers'

/** The page on the owner's screen: its picture, and what fingers, mouse and keys do to it. */

const Box = Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite, Schema.Finite])
const Field = Schema.Struct({ box: Box, kind: Schema.String, focus: Schema.Boolean })
type Field = typeof Field.Type

const Said = Schema.Union([
  Schema.Struct({
    t: Schema.Literal('frame'),
    s: Schema.Finite,
    w: Schema.Finite,
    h: Schema.Finite,
    data: Schema.String,
  }),
  Schema.Struct({ t: Schema.Literal('still'), data: Schema.String }),
  Schema.Struct({
    t: Schema.Literal('page'),
    url: Schema.String,
    title: Schema.String,
    fields: Schema.Array(Field),
  }),
  Schema.Struct({
    t: Schema.Literal('select'),
    box: Box,
    at: Schema.Finite,
    options: Schema.Array(Schema.Struct({ label: Schema.String, off: Schema.Boolean })),
  }),
  Schema.Struct({
    t: Schema.Literal('dialog'),
    kind: Schema.String,
    message: Schema.optional(Schema.String),
    value: Schema.optional(Schema.String),
  }),
  Schema.Struct({ t: Schema.Literal('copied'), text: Schema.String }),
  Schema.Struct({ t: Schema.Literal('taken') }),
  Schema.Struct({ t: Schema.Literal('ended'), why: Schema.String }),
])
type Said = typeof Said.Type
const readSaid = Schema.decodeUnknownSync(Schema.fromJsonString(Said))

type Order = { readonly t: string } & Readonly<Record<string, string | number | boolean>>
type Mode = 'touch' | 'pad'

export type ScreenEvent =
  | { readonly _tag: 'Moved'; readonly host: string }
  | { readonly _tag: 'Ended' }

const DESKTOP_WIDTH = 1280
const MOST_ZOOM = 5
/** How far a tap may miss, in points on the screen. */
const TAP_REACH = 18
const isMac = /Mac|iP(hone|ad|od)/.test(navigator.platform)

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  ...children: ReadonlyArray<Node | string>
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag)
  node.className = className
  node.append(...children)
  return node
}

const icon = (paths: string, className = 'size-4') => {
  const box = el('span', 'contents')
  box.innerHTML = `<svg class="${className} shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`
  return box
}

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high)
const modifiersOf = (e: {
  readonly altKey: boolean
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly shiftKey: boolean
}) => (e.altKey ? 1 : 0) + (e.ctrlKey ? 2 : 0) + (e.metaKey ? 4 : 0) + (e.shiftKey ? 8 : 0)

/** Whether a point is in a box or at most `reach` beside it. */
const isIn = (p: Point, [x, y, w, h]: Field['box'], reach: number) =>
  Math.abs(p.x - x - w / 2) <= w / 2 + reach && Math.abs(p.y - y - h / 2) <= h / 2 + reach

const strangeKeys = new Set(['Process', 'Unidentified', 'Dead'])
/** Keys whose text a phone's keyboard hands over in another way. */
const isTyped = (key: string) => key.length === 1 || key === 'Backspace' || key === 'Enter'
const keyOf = (e: KeyboardEvent) => ({
  key: e.key,
  code: e.code,
  num: e.keyCode,
  m: modifiersOf(e),
})
const textOf = (e: KeyboardEvent) => {
  if (e.key === 'Enter') return '\r'
  return e.key.length === 1 && !e.ctrlKey && !e.metaKey ? e.key : ''
}

const keyboardFor = (kind: string): string => {
  switch (kind) {
    case 'email':
    case 'tel':
    case 'url':
    case 'numeric':
    case 'decimal':
    case 'search':
      return kind
    case 'number':
      return 'decimal'
    default:
      return 'text'
  }
}

const segClass = (on: boolean) =>
  cn(
    'h-9 flex-1 rounded-[8px] text-[13px] font-medium',
    on ? 'bg-card text-foreground shadow-[var(--shadow-card)]' : 'text-muted-foreground',
  )
const keyClass =
  'grid h-10 min-w-10 flex-none place-items-center rounded-[8px] bg-secondary px-3 text-[13px] font-medium text-foreground active:bg-accent aria-pressed:bg-primary aria-pressed:text-primary-foreground'

const picture = async (data: string) => {
  const raw = Uint8Array.from(atob(data), c => c.charCodeAt(0))
  return createImageBitmap(new Blob([raw], { type: 'image/jpeg' }))
}

export interface Screen {
  readonly go: (to: 'back' | 'reload') => void
  readonly close: () => void
}

/** Shows the page of `ask` in `node` until `close`. */
export function openScreen(
  node: HTMLElement,
  ask: string,
  tell: (event: ScreenEvent) => void,
): Screen {
  const isPhone = window.matchMedia('(pointer: coarse)').matches
  const listeners = new AbortController()
  const on = { signal: listeners.signal }
  const hard = { signal: listeners.signal, passive: false }

  // ---- Its parts

  const page = el('canvas', 'absolute left-0 top-0 block')
  const sharp = el('canvas', 'absolute block')
  const world = el('div', 'absolute left-0 top-0 origin-top-left', page, sharp)
  const cursor = el(
    'div',
    'pointer-events-none absolute left-0 top-0 z-10 drop-shadow-[0_1px_1.5px_rgba(0,0,0,0.5)]',
  )
  cursor.innerHTML =
    '<svg class="size-5" viewBox="0 0 24 24"><path d="M4 2l15 12-7 1-4 7z" fill="#111" stroke="#fff" stroke-width="1.6"/></svg>'
  // It holds a character, so that a phone's keyboard has something to delete.
  const typing = el('textarea', 'absolute left-0 top-0 size-px resize-none opacity-0 text-[16px]')
  typing.setAttribute('aria-label', 'The page')
  typing.autocapitalize = 'off'
  typing.setAttribute('autocorrect', 'off')
  typing.autocomplete = 'off'
  typing.spellcheck = false
  typing.tabIndex = 0
  const zoomLabel = el('button', 'h-9 w-13 text-[13px] font-semibold tabular-nums')
  const zoomOut = el('button', 'grid size-9 place-items-center', icon('<path d="M5 12h14"/>'))
  const zoomIn = el(
    'button',
    'grid size-9 place-items-center',
    icon('<path d="M5 12h14M12 5v14"/>'),
  )
  zoomOut.setAttribute('aria-label', 'Zoom out')
  zoomIn.setAttribute('aria-label', 'Zoom in')
  const zoomBar = el(
    'div',
    'absolute right-2.5 bottom-2.5 z-10 flex items-center rounded-full border border-border bg-card/95 shadow-[var(--shadow-card)]',
    zoomOut,
    zoomLabel,
    zoomIn,
  )
  const over = el('div', 'contents')
  const stage = el(
    'div',
    'relative min-h-0 flex-1 touch-none overflow-hidden bg-muted select-none [-webkit-touch-callout:none] [-webkit-user-select:none]',
    world,
    cursor,
    typing,
    ...(isPhone ? [zoomBar] : []),
    over,
  )
  const touchButton = el('button', '', 'Touch')
  const padButton = el('button', '', 'Trackpad')
  const keysButton = el('button', '', 'Keyboard')
  const sizeButton = el(
    'button',
    'h-10 rounded-[10px] bg-secondary px-3 text-[13px] font-medium text-foreground',
  )
  const modes = el(
    'div',
    'flex shrink-0 items-center gap-2 border-t border-border bg-card px-3 py-2',
    el('div', 'flex flex-1 rounded-[10px] bg-secondary p-0.5', touchButton, padButton, keysButton),
    sizeButton,
  )
  const pad = el(
    'div',
    'mx-3 mb-[calc(0.75rem+env(safe-area-inset-bottom))] h-48 shrink-0 touch-none rounded-[16px] border border-border bg-muted select-none [-webkit-touch-callout:none] [-webkit-user-select:none]',
  )
  pad.setAttribute('role', 'group')
  pad.setAttribute('aria-label', 'Trackpad')
  const keyRow = el(
    'div',
    'scrollbar-hide flex shrink-0 gap-1.5 overflow-x-auto border-t border-border bg-card px-2 py-1.5',
  )
  node.replaceChildren(stage, ...(isPhone ? [modes, pad, keyRow] : []))

  // ---- What it knows

  let socket: WebSocket | null = null
  let sent = 0
  let isOver = false
  let mode: Mode = 'touch'
  let isTyping = false
  let isWide = false
  let size = { w: 0, h: 0 }
  /** The highest the stage was at this width, so that a keyboard does not squeeze the page. */
  let tallest = { w: 0, h: 0 }
  let zoom = 1
  let at: Point = { x: 0, y: 0 }
  let pointer: Point = { x: 0, y: 0 }
  let fields: ReadonlyArray<Field> = []
  let isDirty = false
  let stillClip: { x: number; y: number; w: number; h: number } | null = null
  let stillTimer = 0
  let retry = 0
  let copying: ((text: string) => void) | null = null
  let isCommand = false

  const send = (order: Order) => {
    if (socket?.readyState !== WebSocket.OPEN) return
    sent += 1
    socket.send(JSON.stringify({ n: sent, ...order }))
  }

  // ---- The picture

  const least = () => (size.w === 0 ? 1 : Math.min(1, stage.clientWidth / size.w))

  const place = () => {
    const w = stage.clientWidth
    const h = stage.clientHeight
    const wide = size.w * zoom
    const high = size.h * zoom
    at = {
      x: wide <= w ? (w - wide) / 2 : clamp(at.x, w - wide, 0),
      y: high <= h ? 0 : clamp(at.y, h - high, 0),
    }
    world.style.transform = `translate(${at.x}px, ${at.y}px) scale(${zoom})`
    cursor.style.transform = `translate(${at.x + pointer.x * zoom - 3}px, ${at.y + pointer.y * zoom - 2}px)`
    cursor.hidden = mode !== 'pad'
    zoomLabel.textContent = `${Math.round((zoom / least()) * 100)}%`
    askStill()
  }

  const toPage = (p: Point): Point => {
    const box = stage.getBoundingClientRect()
    return { x: (p.x - box.left - at.x) / zoom, y: (p.y - box.top - at.y) / zoom }
  }

  /** Zooms so that `fixed`, a point of the page, stays where it is on the screen. */
  const zoomTo = (next: number, fixed: Point) => {
    const to = clamp(next, least(), MOST_ZOOM * least())
    at = { x: at.x + fixed.x * (zoom - to), y: at.y + fixed.y * (zoom - to) }
    zoom = to
    isDirty = true
    place()
  }

  const centre = (): Point => {
    if (mode === 'pad') return pointer
    const box = stage.getBoundingClientRect()
    return toPage({ x: box.left + box.width / 2, y: box.top + box.height / 2 })
  }

  /** Once the page is at rest, a picture as sharp as the screen takes the place of the video's. */
  const askStill = () => {
    clearTimeout(stillTimer)
    stillTimer = window.setTimeout(() => {
      const scale = Math.min(4, window.devicePixelRatio * zoom)
      if (!isDirty || size.w === 0 || scale <= 1.05) return
      const x = Math.max(0, -at.x / zoom)
      const y = Math.max(0, -at.y / zoom)
      const w = Math.min(size.w - x, stage.clientWidth / zoom)
      const h = Math.min(size.h - y, stage.clientHeight / zoom)
      if (w < 1 || h < 1) return
      isDirty = false
      stillClip = { x, y, w, h }
      send({ t: 'still', ...stillClip, scale })
    }, 160)
  }

  const showFrame = async (frame: Extract<Said, { readonly t: 'frame' }>) => {
    const image = await picture(frame.data)
    send({ t: 'ack', s: frame.s })
    // The first after a new size can still have the old shape.
    if (Math.abs(image.width / image.height - frame.w / frame.h) > 0.01) return image.close()
    if (page.width !== image.width || page.height !== image.height) {
      page.width = image.width
      page.height = image.height
    }
    page.style.width = `${frame.w}px`
    page.style.height = `${frame.h}px`
    page.getContext('2d')?.drawImage(image, 0, 0)
    image.close()
    sharp.hidden = true
    stillClip = null
    isDirty = true
    askStill()
  }

  const showStill = async (data: string) => {
    const clip = stillClip
    if (clip === null || data === '') return
    const image = await picture(data)
    // The page moved on while the picture was made.
    if (stillClip === clip) {
      sharp.width = image.width
      sharp.height = image.height
      sharp.style.cssText = `left:${clip.x}px;top:${clip.y}px;width:${clip.w}px;height:${clip.h}px`
      sharp.getContext('2d')?.drawImage(image, 0, 0)
      sharp.hidden = false
    }
    image.close()
  }

  // ---- Its size

  const measure = () => {
    const w = stage.clientWidth
    if (w === 0) return
    const h = stage.clientHeight
    if (tallest.w !== w) tallest = { w, h: 0 }
    if (!isTyping || !isPhone) tallest = { w, h: Math.max(isPhone ? tallest.h : 0, h) }
    const next =
      isPhone && isWide
        ? { w: DESKTOP_WIDTH, h: Math.round((DESKTOP_WIDTH * tallest.h) / w) }
        : { w, h: tallest.h }
    if (next.w !== size.w || next.h !== size.h) {
      const isNew = next.w !== size.w
      size = next
      if (isNew) {
        zoom = least()
        at = { x: 0, y: 0 }
        pointer = { x: next.w / 2, y: Math.min(next.h / 2, 300) }
      }
      send({ t: 'size', w: next.w, h: next.h, phone: isPhone && !isWide })
    }
    zoom = Math.max(zoom, least())
    place()
  }

  // ---- Lists and questions, which Chrome cannot show itself

  const closeOver = () => over.replaceChildren()

  const showList = (list: Extract<Said, { readonly t: 'select' }>) => {
    const [x, y, , h] = list.box
    const menu = el(
      'div',
      isPhone
        ? 'absolute inset-x-2.5 bottom-2.5 z-20 max-h-[60%] overflow-y-auto overscroll-contain rounded-[16px] border border-border bg-card p-1.5 shadow-[var(--shadow-popover)] touch-pan-y'
        : 'absolute z-20 max-h-72 min-w-40 overflow-y-auto rounded-[10px] border border-border bg-card p-1 shadow-[var(--shadow-popover)]',
    )
    menu.setAttribute('role', 'listbox')
    if (!isPhone) {
      menu.style.left = `${clamp(at.x + x * zoom, 4, Math.max(4, stage.clientWidth - 200))}px`
      const under = at.y + (y + h) * zoom + 4
      if (under > stage.clientHeight - 200)
        menu.style.bottom = `${stage.clientHeight - at.y - y * zoom + 4}px`
      else menu.style.top = `${under}px`
    }
    list.options.forEach((option, index) => {
      const row = el(
        'button',
        'flex h-11 w-full items-center rounded-[10px] px-3 text-left text-[15px] text-foreground hover:bg-accent disabled:opacity-50 aria-selected:bg-accent md:h-7 md:rounded-[6px] md:px-2 md:text-[13px]',
        el('span', 'truncate', option.label),
      )
      row.setAttribute('role', 'option')
      row.setAttribute('aria-selected', String(index === list.at))
      row.disabled = option.off
      row.addEventListener('click', () => {
        send({ t: 'pick', at: index })
        closeOver()
        if (!isPhone) typing.focus()
      })
      menu.append(row)
    })
    const shade = el('div', 'absolute inset-0 z-10')
    shade.addEventListener('pointerdown', closeOver)
    over.replaceChildren(shade, menu)
  }

  const button = (label: string, isMain: boolean) =>
    el(
      'button',
      cn(
        'h-10 rounded-[10px] px-4 text-[15px] font-medium md:h-7 md:rounded-[7px] md:px-2.5 md:text-[13px]',
        isMain
          ? 'bg-primary text-primary-foreground hover:bg-primary-hover'
          : 'border border-input bg-card text-foreground hover:bg-accent',
      ),
      label,
    )

  const card = (...children: ReadonlyArray<Node>) =>
    el(
      'div',
      'absolute inset-0 z-20 grid place-items-center bg-black/20 p-4',
      el(
        'div',
        'flex max-w-sm min-w-64 flex-col gap-3 rounded-[16px] border border-border bg-card p-4 text-[15px] text-foreground shadow-[var(--shadow-popover)] md:rounded-[12px] md:text-[13px]',
        ...children,
      ),
    )

  const showDialog = (said: Extract<Said, { readonly t: 'dialog' }>) => {
    if (said.kind === '') return closeOver()
    const input = el(
      'input',
      'h-10 rounded-[10px] border border-input bg-card px-3 text-base md:h-8',
    )
    input.value = said.value ?? ''
    const answer = (ok: boolean) => {
      send({ t: 'dialog', ok, text: input.value })
      closeOver()
      if (!isPhone) typing.focus()
    }
    const no = button('Cancel', false)
    const yes = button('OK', true)
    no.addEventListener('click', () => answer(false))
    yes.addEventListener('click', () => answer(true))
    const text = said.kind === 'beforeunload' ? 'Leave this page?' : (said.message ?? '')
    over.replaceChildren(
      card(
        el('p', 'max-h-60 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]', text),
        ...(said.kind === 'prompt' ? [input] : []),
        el('div', 'flex justify-end gap-2', ...(said.kind === 'alert' ? [yes] : [no, yes])),
      ),
    )
    ;(said.kind === 'prompt' ? input : yes).focus()
  }

  const showTaken = () => {
    const take = button('Take over here', true)
    take.addEventListener('click', () => {
      closeOver()
      connect()
    })
    over.replaceChildren(
      card(
        el('p', 'text-center font-medium', 'Open on another device'),
        el('div', 'flex justify-center', take),
      ),
    )
  }

  // ---- The server

  const learn = (now: Extract<Said, { readonly t: 'page' }>) => {
    fields = now.fields
    const url = URL.canParse(now.url) ? new URL(now.url) : null
    tell({ _tag: 'Moved', host: url?.host ?? '' })
    const field = fields.find(f => f.focus)
    if (field !== undefined) typing.inputMode = keyboardFor(field.kind)
  }

  const heard = (said: Said) => {
    switch (said.t) {
      case 'frame':
        void showFrame(said)
        return
      case 'still':
        void showStill(said.data)
        return
      case 'page':
        learn(said)
        return
      case 'select':
        showList(said)
        return
      case 'dialog':
        showDialog(said)
        return
      case 'copied':
        copying?.(said.text)
        copying = null
        return
      case 'taken':
        socket?.close()
        socket = null
        showTaken()
        return
      case 'ended':
        isOver = true
        tell({ _tag: 'Ended' })
        return
    }
  }

  const connect = () => {
    const mine = new WebSocket(wsServerUrl(`/api/browser/view?ask=${encodeURIComponent(ask)}`))
    socket = mine
    sent = 0
    mine.addEventListener('open', () => {
      size = { w: 0, h: 0 }
      measure()
    })
    mine.addEventListener('message', event => heard(readSaid(event.data)))
    mine.addEventListener('close', () => {
      if (isOver || socket !== mine) return
      socket = null
      retry = window.setTimeout(connect, 1000)
    })
  }

  // ---- A mouse

  const buttonNames = ['left', 'middle', 'right'] as const
  const onMouse = (k: 'down' | 'up' | 'move', e: MouseEvent) => {
    const p = toPage({ x: e.clientX, y: e.clientY })
    pointer = p
    send({
      t: 'mouse',
      k,
      ...p,
      b: k === 'move' ? 'none' : (buttonNames[e.button] ?? 'none'),
      bs: e.buttons & 7,
      c: k === 'move' ? 0 : Math.max(1, e.detail),
      m: modifiersOf(e),
    })
  }
  let nextMove: MouseEvent | null = null
  const flushMove = () => {
    if (nextMove !== null) onMouse('move', nextMove)
    nextMove = null
  }
  /** Moves the view while there is more of it, and returns what is left for the page to scroll. */
  const pan = (dx: number, dy: number): Point => {
    const from = at
    at = { x: at.x - dx, y: at.y - dy }
    isDirty = isDirty || zoom > least()
    place()
    return { x: dx - (from.x - at.x), y: dy - (from.y - at.y) }
  }
  const scroll = (dx: number, dy: number, where: Point, m = 0) => {
    const rest = pan(dx, dy)
    if (Math.abs(rest.x) < 0.5 && Math.abs(rest.y) < 0.5) return
    send({ t: 'wheel', ...where, dx: rest.x / zoom, dy: rest.y / zoom, m })
  }

  const listenToMouse = () => {
    stage.addEventListener(
      'mousedown',
      e => {
        if (e.target instanceof Node && over.contains(e.target)) return
        e.preventDefault()
        typing.focus()
        flushMove()
        onMouse('down', e)
        const release = (up: MouseEvent) => {
          flushMove()
          onMouse('up', up)
        }
        window.addEventListener('mouseup', release, { ...on, once: true })
      },
      on,
    )
    window.addEventListener(
      'mousemove',
      e => {
        if (e.buttons === 0 && !(e.target instanceof Node && stage.contains(e.target))) return
        if (e.target instanceof Node && over.contains(e.target)) return
        if (nextMove === null) requestAnimationFrame(flushMove)
        nextMove = e
      },
      on,
    )
    stage.addEventListener('contextmenu', e => e.preventDefault(), on)
    stage.addEventListener(
      'wheel',
      e => {
        if (e.target instanceof Node && over.contains(e.target)) return
        e.preventDefault()
        const p = toPage({ x: e.clientX, y: e.clientY })
        // Browsers report a pinch as a wheel with Control held.
        if (e.ctrlKey) return zoomTo(zoom * Math.exp(-e.deltaY / 100), p)
        const unit = e.deltaMode === 1 ? 18 : 1
        scroll(e.deltaX * unit, e.deltaY * unit, p, modifiersOf(e))
      },
      hard,
    )
  }

  // ---- Fingers

  const press = (k: 'down' | 'up' | 'move', c = 1) =>
    send({
      t: 'mouse',
      k,
      ...pointer,
      b: k === 'move' ? 'none' : 'left',
      bs: k === 'up' ? 0 : 1,
      c,
    })

  const tap = (p: Point) => {
    const reach = TAP_REACH / zoom
    // The keyboard only opens inside the tap itself, so this cannot wait for the page.
    const hit = fields.find(({ box }) => isIn(p, box, reach))
    if (hit !== undefined) {
      typing.inputMode = keyboardFor(hit.kind)
      openKeyboard(hit)
    } else if (isTyping) typing.blur()
    send({ t: 'tap', ...p, r: reach })
  }

  const openKeyboard = (field: Field | undefined) => {
    typing.focus({ preventScroll: true })
    if (field === undefined) return
    const [x, y, w, h] = field.box
    // Once the keyboard is up, the field sits in the middle of what is left.
    window.setTimeout(() => {
      at = {
        x: stage.clientWidth / 2 - (x + w / 2) * zoom,
        y: stage.clientHeight / 2 - (y + h / 2) * zoom,
      }
      isDirty = true
      place()
    }, 350)
  }

  const movePointer = (dx: number, dy: number, isDragging: boolean) => {
    pointer = {
      x: clamp(pointer.x + (dx * 1.4) / zoom, 0, size.w - 1),
      y: clamp(pointer.y + (dy * 1.4) / zoom, 0, size.h - 1),
    }
    // The view follows once the pointer nears its edge.
    const edge = 28
    const x = at.x + pointer.x * zoom
    const y = at.y + pointer.y * zoom
    at = {
      x: at.x + (x < edge ? edge - x : Math.min(0, stage.clientWidth - edge - x)),
      y: at.y + (y < edge ? edge - y : Math.min(0, stage.clientHeight - edge - y)),
    }
    isDirty = isDirty || zoom > least()
    place()
    send({ t: 'mouse', k: 'move', ...pointer, b: 'none', bs: isDragging ? 1 : 0, c: 0 })
  }

  const clickPointer = (count: number) => {
    press('down', count)
    press('up', count)
    const hit = fields.find(({ box }) => isIn(pointer, box, 0))
    if (hit !== undefined) openKeyboard(hit)
  }

  /** What fingers do to the page itself. */
  const touching: Hands = {
    pinch: (by, from, to) => {
      zoomTo(zoom * by, toPage(to))
      pan(from.x - to.x, from.y - to.y)
    },
    slide: null,
    move: (dx, dy, from) => scroll(-dx, -dy, toPage(from)),
    drag: null,
    drop: () => undefined,
    tap: (p, count) => {
      if (count === 2 && isWide) zoomTo(zoom > least() * 1.2 ? least() : least() * 2.4, toPage(p))
      else tap(toPage(p))
    },
    glides: true,
  }

  /** What they do when they move a pointer, as on a trackpad. */
  const pointing: Hands = {
    pinch: by => zoomTo(zoom * by, pointer),
    slide: (from, to) => scroll(from.x - to.x, from.y - to.y, pointer),
    move: (dx, dy, _from, isDragging) => movePointer(dx, dy, isDragging),
    drag: () => press('down'),
    drop: () => press('up'),
    tap: (_p, count) => clickPointer(count),
    glides: false,
  }

  const listenToFingers = (area: HTMLElement) =>
    followFingers(area, {
      hands: () => (mode === 'pad' ? pointing : touching),
      isOther: target =>
        target instanceof Node && (over.contains(target) || zoomBar.contains(target)),
      signal: listeners.signal,
    })

  // ---- Keys

  const copy = (what: 'copy' | 'cut') => {
    const text = new Promise<string>(resolve => {
      copying = resolve
    })
    send({ t: 'edit', do: what })
    // Safari lets a page write what it does not have yet only inside such an item.
    void navigator.clipboard.write([
      new ClipboardItem({ 'text/plain': text.then(t => new Blob([t], { type: 'text/plain' })) }),
    ])
  }

  /** Editing keys do the same on every computer, whichever one the page runs on. */
  const command = (key: string, isShift: boolean): boolean => {
    switch (key.toLowerCase()) {
      case 'c':
        copy('copy')
        return true
      case 'x':
        copy('cut')
        return true
      case 'a':
        send({ t: 'edit', do: 'selectAll' })
        return true
      case 'z':
        send({ t: 'edit', do: isShift ? 'redo' : 'undo' })
        return true
      default:
        return false
    }
  }

  const type = (text: string) => {
    if (text.length === 1 && text >= ' ' && text <= '~') send({ t: 'press', key: text })
    else if (text !== '') send({ t: 'text', text })
  }

  const onKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation()
    if (e.isComposing || strangeKeys.has(e.key)) return
    if (isMac ? e.metaKey : e.ctrlKey) {
      // The browser hands over what it pastes by itself.
      if (e.key.toLowerCase() !== 'v' && command(e.key, e.shiftKey)) e.preventDefault()
      return
    }
    // A phone's keyboard says what it typed by `beforeinput`.
    if (isPhone && isTyped(e.key)) return
    e.preventDefault()
    send({ t: 'key', k: 'down', ...keyOf(e), text: textOf(e) })
  }

  const onBeforeInput = (e: InputEvent) => {
    if (e.isComposing || e.inputType === 'insertCompositionText') return
    e.preventDefault()
    if (e.inputType === 'insertFromPaste') return
    if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak')
      return send({ t: 'press', key: 'Enter' })
    if (e.inputType.startsWith('delete')) return send({ t: 'press', key: 'Backspace' })
    const text = e.data ?? e.dataTransfer?.getData('text/plain') ?? ''
    if (!isCommand) return type(text)
    setCommand(false)
    if (text === 'v') paste()
    else command(text, false)
  }

  const listenToKeys = () => {
    typing.value = ' '
    typing.addEventListener('keydown', onKeyDown, on)
    typing.addEventListener(
      'keyup',
      e => {
        e.stopPropagation()
        if (!isPhone || !isTyped(e.key)) send({ t: 'key', k: 'up', ...keyOf(e) })
      },
      on,
    )
    typing.addEventListener('beforeinput', onBeforeInput, on)
    typing.addEventListener(
      'compositionend',
      e => {
        type(e.data)
        // The next character needs an empty line to be composed on.
        window.setTimeout(() => {
          typing.value = ' '
        })
      },
      on,
    )
    typing.addEventListener(
      'paste',
      e => {
        e.preventDefault()
        send({ t: 'text', text: e.clipboardData?.getData('text/plain') ?? '' })
      },
      on,
    )
    typing.addEventListener('focus', () => setTyping(true), on)
    typing.addEventListener('blur', () => setTyping(false), on)
  }

  const paste = () => {
    void navigator.clipboard.readText().then(text => send({ t: 'text', text }))
  }

  // ---- A phone's controls

  const commandKey = el('button', keyClass, isMac ? '⌘' : 'Ctrl')
  commandKey.setAttribute('aria-label', 'Command')
  const setCommand = (next: boolean) => {
    isCommand = next
    commandKey.setAttribute('aria-pressed', String(next))
  }

  const drawControls = () => {
    if (!isPhone) return
    touchButton.className = segClass(mode === 'touch')
    padButton.className = segClass(mode === 'pad')
    keysButton.className = segClass(false)
    sizeButton.textContent = isWide ? 'Desktop' : 'Phone'
    sizeButton.setAttribute('aria-label', `Page size: ${isWide ? 'desktop' : 'phone'}`)
    modes.hidden = isTyping
    modes.style.paddingBottom = mode === 'pad' ? '' : 'calc(0.5rem + env(safe-area-inset-bottom))'
    pad.hidden = isTyping || mode !== 'pad'
    keyRow.hidden = !isTyping
    zoomBar.hidden = isTyping
    for (const part of [modes, pad, keyRow, zoomBar]) part.style.display = part.hidden ? 'none' : ''
  }

  const setTyping = (next: boolean) => {
    if (isTyping === next) return
    isTyping = next
    setCommand(false)
    drawControls()
    measure()
  }

  const onPress = (target: HTMLElement, act: () => void) => {
    // A press must not take the focus, which would close the keyboard.
    target.addEventListener('mousedown', e => e.preventDefault(), on)
    target.addEventListener('click', act, on)
  }

  const listenToControls = () => {
    onPress(zoomOut, () => zoomTo(zoom / 1.4, centre()))
    onPress(zoomIn, () => zoomTo(zoom * 1.4, centre()))
    onPress(zoomLabel, () => zoomTo(least(), centre()))
    onPress(touchButton, () => {
      mode = 'touch'
      drawControls()
      measure()
    })
    onPress(padButton, () => {
      mode = 'pad'
      drawControls()
      measure()
    })
    onPress(keysButton, () => openKeyboard(fields.find(f => f.focus)))
    onPress(sizeButton, () => {
      isWide = !isWide
      drawControls()
      measure()
    })
    const pasteKey = el('button', keyClass, 'Paste')
    onPress(pasteKey, paste)
    onPress(commandKey, () => setCommand(!isCommand))
    const keys = [
      ['Tab', 'Tab'],
      ['Esc', 'Escape'],
      ['←', 'ArrowLeft'],
      ['→', 'ArrowRight'],
      ['↑', 'ArrowUp'],
      ['↓', 'ArrowDown'],
    ] as const
    keyRow.append(pasteKey)
    for (const [label, key] of keys) {
      const k = el('button', keyClass, label)
      k.setAttribute('aria-label', key)
      onPress(k, () => send({ t: 'press', key }))
      keyRow.append(k)
      if (key === 'Escape') keyRow.append(commandKey)
    }
    setCommand(false)
    // Safari zooms the whole app by gestures of its own.
    for (const name of ['gesturestart', 'gesturechange', 'gestureend'])
      node.addEventListener(name, e => e.preventDefault(), hard)
  }

  // ---- Start

  listenToKeys()
  if (isPhone) {
    listenToFingers(stage)
    listenToFingers(pad)
    listenToControls()
  } else {
    listenToMouse()
    typing.focus()
  }
  drawControls()
  window.addEventListener('resize', measure, on)
  window.visualViewport?.addEventListener('resize', measure, on)
  connect()

  return {
    go: to => send({ t: 'go', to }),
    close: () => {
      isOver = true
      listeners.abort()
      clearTimeout(stillTimer)
      clearTimeout(retry)
      socket?.close()
    },
  }
}
