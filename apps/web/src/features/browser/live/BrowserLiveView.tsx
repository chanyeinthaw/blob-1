import type { BrowserFrame } from '@blob-1/client/api'
import type { BrowserTab, InputEvent } from '@blob-1/contracts'
import { useAtomValue } from '@effect/atom-react'
import { Effect } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { ArrowLeft, ArrowRight, RotateCw } from 'lucide-react'
import {
  type ClipboardEvent,
  type CompositionEvent,
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'

import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { connectionAtom } from '~/features/session/connection'
import { useBotApi } from '~/lib/useBotApi'
import { cn } from '~/lib/utils'

const MULTI_CLICK_MS = 500
const MULTI_CLICK_SLOP_PX = 4

/** The remote browser runs on Linux, where shortcuts use Ctrl: on a Mac, Cmd is sent as Ctrl. */
const isMac = /Mac|iPhone|iPad/.test(navigator.platform)

const modifiersOf = (event: {
  readonly altKey: boolean
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly shiftKey: boolean
}): number =>
  (event.altKey ? 1 : 0) |
  (event.ctrlKey || (isMac && event.metaKey) ? 2 : 0) |
  (event.metaKey && !isMac ? 4 : 0) |
  (event.shiftKey ? 8 : 0)

/** The platform's shortcut modifier: Cmd on a Mac, Ctrl elsewhere. */
const shortcutKey = (event: KeyboardEvent<HTMLTextAreaElement>): boolean =>
  isMac ? event.metaKey : event.ctrlKey

const mouseButton = (button: number): 'left' | 'middle' | 'right' | 'none' =>
  button === 0 ? 'left' : button === 1 ? 'middle' : button === 2 ? 'right' : 'none'

interface PagePoint {
  readonly x: number
  readonly y: number
}

interface ActivePress {
  readonly buttons: Set<number>
  point: PagePoint
}

const isPasteShortcut = (event: KeyboardEvent<HTMLTextAreaElement>): boolean =>
  ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') ||
  (event.shiftKey && event.key === 'Insert')

/** Copy or cut: the selection lives in the remote page, so it is fetched, not forwarded. */
const clipboardShortcut = (event: KeyboardEvent<HTMLTextAreaElement>): 'copy' | 'cut' | null => {
  if (!shortcutKey(event) || event.altKey) return null
  const key = event.key.toLowerCase()
  return key === 'c' ? 'copy' : key === 'x' ? 'cut' : null
}

/** Paints newest-first JPEG frames, decoding one at a time so slow frames never queue up. */
function createFramePainter(canvas: HTMLCanvasElement) {
  let closed = false
  let decoding = false
  let latest: BrowserFrame | null = null

  const paintNext = () => {
    if (closed || latest === null) {
      decoding = false
      return
    }
    const frame = latest
    latest = null
    void createImageBitmap(new Blob([frame.jpeg], { type: 'image/jpeg' }))
      .then(bitmap => {
        if (!closed && latest === null) {
          if (canvas.width !== frame.width) canvas.width = frame.width
          if (canvas.height !== frame.height) canvas.height = frame.height
          canvas.getContext('2d')?.drawImage(bitmap, 0, 0, frame.width, frame.height)
        }
        bitmap.close()
      })
      .catch(() => {
        // A malformed or canceled frame is dropped; the next frame carries the full image.
      })
      .finally(paintNext)
  }

  const paint = () => paintNext()

  return {
    push(frame: BrowserFrame) {
      latest = frame
      if (!decoding) {
        decoding = true
        void paint()
      }
    },
    close() {
      closed = true
      latest = null
    },
  }
}

function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible')
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  return visible
}

const sendIgnored = <A, E>(effect: Effect.Effect<A, E>): void => {
  void Effect.runPromise(effect).catch(() => undefined)
}

const keyInput = (
  event: KeyboardEvent<HTMLTextAreaElement>,
  action: 'down' | 'up',
): InputEvent => ({
  kind: 'key',
  action,
  key: event.key,
  code: event.code,
  keyCode: event.nativeEvent.keyCode,
  text:
    action === 'down' && event.key.length === 1 && !event.ctrlKey && !event.metaKey
      ? event.key
      : null,
  modifiers: modifiersOf(event),
})

const mouseInput = (
  event: PointerEvent<HTMLCanvasElement>,
  action: 'down' | 'up' | 'move',
  clickCount: number,
  point: PagePoint,
  button: 'left' | 'middle' | 'right' | 'none',
): InputEvent => ({
  kind: 'mouse',
  action,
  x: point.x,
  y: point.y,
  button,
  clickCount,
  modifiers: modifiersOf(event),
})

interface BrowserLiveViewProps {
  readonly instanceKey: string
  readonly tab: BrowserTab
  readonly onTakeControl: () => void
  readonly onReleaseControl: () => void
}

/** Live browser canvas plus input capture for the viewer who currently controls the tab. */
export function BrowserLiveView(props: BrowserLiveViewProps) {
  const api = useBotApi(props.instanceKey)
  const visible = useDocumentVisible()
  const boxRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const frameHeaderRef = useRef<Pick<BrowserFrame, 'width' | 'height'> | null>(null)
  const activePressesRef = useRef(new Map<number, ActivePress>())
  const controllingRef = useRef(false)
  const inputFrameRef = useRef<number | null>(null)
  const pendingMoveRef = useRef<InputEvent | null>(null)
  const pendingWheelRef = useRef<InputEvent | null>(null)
  const lastClickRef = useRef<{
    readonly button: 'left' | 'middle' | 'right' | 'none'
    readonly time: number
    readonly x: number
    readonly y: number
    readonly count: number
  } | null>(null)
  const [streamState, setStreamState] = useState<'connecting' | 'live' | 'stopped'>('connecting')
  const [retrySeq, setRetrySeq] = useState(0)
  const connectionResult = useAtomValue(connectionAtom)
  const socketConnected = AsyncResult.match(connectionResult, {
    onInitial: () => null,
    onFailure: () => false,
    onSuccess: ({ value }) => value,
  })
  const sawSocketConnectedRef = useRef(false)
  // The server drops a viewer whose socket falls behind (backpressure) and
  // pushes a tab change. A successful watch means this socket is a viewer;
  // a later `watching: false` may still be a list fetched before the watch
  // registered, so it is confirmed with a fresh `browser.tabs` first.
  const sawWatchingRef = useRef(false)
  // Bumped per watch attempt so a confirmation from an older attempt is ignored.
  const watchSeqRef = useRef(0)
  const control = props.tab.control
  const controlling = control === 'you'
  const tabId = props.tab.tab

  useEffect(() => {
    controllingRef.current = controlling
    if (!controlling) {
      pendingMoveRef.current = null
      pendingWheelRef.current = null
      lastClickRef.current = null
      activePressesRef.current.clear()
      inputRef.current?.blur()
    }
  }, [controlling])

  // Release control even when the sheet is closed without using the button.
  const releaseControlRef = useRef(props.onReleaseControl)
  useEffect(() => {
    releaseControlRef.current = props.onReleaseControl
  }, [props.onReleaseControl])
  useEffect(
    () => () => {
      if (controllingRef.current) releaseControlRef.current()
    },
    [],
  )

  useEffect(() => {
    if (socketConnected === null) return
    if (socketConnected) {
      sawSocketConnectedRef.current = true
    } else if (sawSocketConnectedRef.current) {
      setStreamState('stopped')
    }
  }, [socketConnected])

  // Asks the server directly whether this socket still watches the tab, so a
  // list fetched before the watch registered can't be mistaken for removal.
  // Only the current watch attempt (`seq`) may mark the stream stopped.
  const confirmWatching = useCallback(
    (seq: number) => {
      if (api === null) return
      Effect.runPromise(api.request('browser.tabs', {}))
        .then(({ tabs }) => {
          if (seq !== watchSeqRef.current || !sawWatchingRef.current) return
          if (tabs.some(entry => entry.tab === tabId && entry.watching)) return
          sawWatchingRef.current = false
          setStreamState('stopped')
        })
        .catch(() => {})
    },
    [api, tabId],
  )

  // `props.tab` is a new object on every `browser.tabs` refresh: re-check on
  // each one, since `watching` can stay false across a watch and a removal.
  const tab = props.tab
  useEffect(() => {
    if (tab.watching) {
      sawWatchingRef.current = true
      return
    }
    if (sawWatchingRef.current) confirmWatching(watchSeqRef.current)
  }, [confirmWatching, tab])

  useEffect(() => {
    void retrySeq
    if (api === null || !visible) return
    sawWatchingRef.current = false
    watchSeqRef.current += 1
    const seq = watchSeqRef.current
    const canvas = canvasRef.current
    const box = boxRef.current
    if (canvas === null || box === null) return

    let canceled = false
    setStreamState('connecting')
    const painter = createFramePainter(canvas)

    const unsubscribe = api.subscribeBrowserFrames(tabId, frame => {
      if (canceled) return
      // Ack before decoding so a slow decoder never stalls the server-side stream.
      sendIgnored(api.request('browser.ack', { tab: frame.tab, frame: frame.frame }))
      frameHeaderRef.current = { width: frame.width, height: frame.height }
      setStreamState('live')
      painter.push(frame)
    })

    const rect = box.getBoundingClientRect()
    const ratio = window.devicePixelRatio || 1
    Effect.runPromise(
      api.request('browser.watch', {
        tab: tabId,
        width: Math.max(1, Math.round(rect.width * ratio)),
        height: Math.max(1, Math.round(rect.height * ratio)),
      }),
    )
      .then(() => {
        // Registered as a viewer. A removal may already have happened while
        // the reply was in flight, with its refreshes ignored, so confirm now.
        if (canceled || seq !== watchSeqRef.current) return
        sawWatchingRef.current = true
        confirmWatching(seq)
      })
      .catch(() => {
        if (!canceled) setStreamState('stopped')
      })

    return () => {
      canceled = true
      painter.close()
      unsubscribe()
      sendIgnored(api.request('browser.unwatch', { tab: tabId }))
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- retrySeq intentionally restarts the stream after a failure
  }, [api, confirmWatching, tabId, retrySeq, visible])

  const sendInput = (event: InputEvent) => {
    if (api !== null && controllingRef.current) {
      sendIgnored(api.request('browser.input', { tab: tabId, event }))
    }
  }

  const rawPagePoint = (
    clientX: number,
    clientY: number,
  ): { readonly point: PagePoint; readonly width: number; readonly height: number } | null => {
    const canvas = canvasRef.current
    const header = frameHeaderRef.current
    if (canvas === null || header === null) return null
    const rect = canvas.getBoundingClientRect()
    const scale = Math.min(rect.width / header.width, rect.height / header.height)
    const width = header.width * scale
    const height = header.height * scale
    const left = rect.left + (rect.width - width) / 2
    const top = rect.top + (rect.height - height) / 2
    return {
      point: { x: (clientX - left) / scale, y: (clientY - top) / scale },
      width: header.width,
      height: header.height,
    }
  }

  const pagePoint = (clientX: number, clientY: number): PagePoint | null => {
    const raw = rawPagePoint(clientX, clientY)
    if (raw === null) return null
    const { point, width, height } = raw
    return point.x < 0 || point.y < 0 || point.x > width || point.y > height ? null : point
  }

  const clampedPagePoint = (clientX: number, clientY: number): PagePoint | null => {
    const raw = rawPagePoint(clientX, clientY)
    if (raw === null) return null
    return {
      x: Math.min(Math.max(raw.point.x, 0), raw.width),
      y: Math.min(Math.max(raw.point.y, 0), raw.height),
    }
  }

  const flushInputFrame = () => {
    inputFrameRef.current = null
    const move = pendingMoveRef.current
    const wheel = pendingWheelRef.current
    pendingMoveRef.current = null
    pendingWheelRef.current = null
    if (move !== null) sendInput(move)
    if (wheel !== null) sendInput(wheel)
  }

  const queueInputFrame = (event: InputEvent) => {
    if (event.kind === 'mouse' && event.action === 'move') {
      pendingMoveRef.current = event
    } else if (event.kind === 'wheel') {
      const previous = pendingWheelRef.current
      pendingWheelRef.current =
        previous !== null && previous.kind === 'wheel'
          ? {
              ...event,
              deltaX: previous.deltaX + event.deltaX,
              deltaY: previous.deltaY + event.deltaY,
            }
          : event
    }
    if (inputFrameRef.current === null) {
      inputFrameRef.current = requestAnimationFrame(flushInputFrame)
    }
  }

  const mouseEvent = (
    event: PointerEvent<HTMLCanvasElement>,
    action: 'down' | 'up' | 'move',
    clickCount: number,
  ) => {
    const point = pagePoint(event.clientX, event.clientY)
    if (point === null) return null
    return mouseInput(
      event,
      action,
      clickCount,
      point,
      action === 'move' ? 'none' : mouseButton(event.button),
    )
  }

  const clickCountFor = (event: PointerEvent<HTMLCanvasElement>, point: PagePoint): number => {
    const button = mouseButton(event.button)
    const now = performance.now()
    const last = lastClickRef.current
    const count =
      last !== null &&
      last.button === button &&
      now - last.time < MULTI_CLICK_MS &&
      Math.abs(last.x - point.x) < MULTI_CLICK_SLOP_PX &&
      Math.abs(last.y - point.y) < MULTI_CLICK_SLOP_PX
        ? last.count + 1
        : 1
    lastClickRef.current = { button, time: now, x: point.x, y: point.y, count }
    return count
  }

  const onPointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!controllingRef.current) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    inputRef.current?.focus()
    const point = pagePoint(event.clientX, event.clientY)
    if (point === null) return
    const input = mouseEvent(event, 'down', clickCountFor(event, point))
    if (input !== null) {
      sendInput(input)
      const press = activePressesRef.current.get(event.pointerId) ?? {
        buttons: new Set<number>(),
        point,
      }
      press.buttons.add(event.button)
      press.point = point
      activePressesRef.current.set(event.pointerId, press)
    }
  }

  const endPress = (event: PointerEvent<HTMLCanvasElement>) => {
    const press = activePressesRef.current.get(event.pointerId)
    if (press === undefined) return
    const point = clampedPagePoint(event.clientX, event.clientY) ?? press.point
    for (const button of press.buttons) {
      sendInput(mouseInput(event, 'up', 1, point, mouseButton(button)))
    }
    activePressesRef.current.delete(event.pointerId)
  }

  const onPointerUp = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!controllingRef.current) return
    event.preventDefault()
    const press = activePressesRef.current.get(event.pointerId)
    if (press !== undefined && press.buttons.has(event.button)) {
      const point = clampedPagePoint(event.clientX, event.clientY) ?? press.point
      sendInput(mouseInput(event, 'up', 1, point, mouseButton(event.button)))
      press.buttons.delete(event.button)
      if (press.buttons.size === 0) activePressesRef.current.delete(event.pointerId)
    } else {
      const input = mouseEvent(event, 'up', 1)
      if (input !== null) sendInput(input)
    }
    if (
      activePressesRef.current.get(event.pointerId) === undefined &&
      event.currentTarget.hasPointerCapture(event.pointerId)
    ) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const onPointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!controllingRef.current) return
    const point = pagePoint(event.clientX, event.clientY)
    if (point !== null) {
      const press = activePressesRef.current.get(event.pointerId)
      if (press !== undefined) press.point = point
    }
    const input = mouseEvent(event, 'move', 1)
    if (input !== null) queueInputFrame(input)
  }

  useEffect(() => {
    const canvas = canvasRef.current
    if (canvas === null) return
    const onWheel = (event: WheelEvent) => {
      if (!controllingRef.current) return
      event.preventDefault()
      const point = pagePoint(event.clientX, event.clientY)
      if (point === null) return
      queueInputFrame({
        kind: 'wheel',
        x: point.x,
        y: point.y,
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        modifiers: modifiersOf(event),
      })
    }
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => canvas.removeEventListener('wheel', onWheel)
  })

  // Browser resize is only controller-driven; watchers just receive the stream they were given.
  useEffect(() => {
    if (api === null || !controlling) return
    const box = boxRef.current
    if (box === null) return
    let timer: number | undefined
    const sendResize = () => {
      const rect = box.getBoundingClientRect()
      sendIgnored(
        api.request('browser.resize', {
          tab: tabId,
          width: Math.max(1, Math.round(rect.width)),
          height: Math.max(1, Math.round(rect.height)),
        }),
      )
    }
    sendResize()
    // oxlint-disable-next-line web/no-raw-resize-observer -- this reports a remote viewport size; it never commits React layout state
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer)
      timer = window.setTimeout(sendResize, 180)
    })
    observer.observe(box)
    return () => {
      window.clearTimeout(timer)
      observer.disconnect()
    }
  }, [api, controlling, tabId])

  // Copies the remote page's selection to this computer's clipboard. The
  // write starts inside the key press, with the text arriving later through a
  // ClipboardItem promise, because Safari only allows clipboard writes during
  // the user's gesture. A cut deletes the selection only after the copy worked.
  const [copyFailed, setCopyFailed] = useState(false)
  useEffect(() => {
    if (!copyFailed) return
    const timer = window.setTimeout(() => setCopyFailed(false), 3000)
    return () => window.clearTimeout(timer)
  }, [copyFailed])
  const copySelection = (cut: boolean) => {
    if (api === null) return
    const text = Effect.runPromise(api.request('browser.copy', { tab: tabId })).then(reply => {
      // An empty selection leaves the clipboard as it was.
      if (reply.text === '') throw new Error('nothing selected')
      return reply.text
    })
    const item = new ClipboardItem({
      'text/plain': text.then(value => new Blob([value], { type: 'text/plain' })),
    })
    navigator.clipboard
      .write([item])
      .then(() => {
        if (!cut) return
        const backspace = {
          key: 'Backspace',
          code: 'Backspace',
          keyCode: 8,
          text: null,
          modifiers: 0,
        }
        sendInput({ kind: 'key', action: 'down', ...backspace })
        sendInput({ kind: 'key', action: 'up', ...backspace })
      })
      .catch(() => {
        // Nothing selected is not a failure worth showing.
        void text.then(
          () => setCopyFailed(true),
          () => {},
        )
      })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!controllingRef.current || isPasteShortcut(event)) return
    event.preventDefault()
    // On a Mac, Cmd itself is not forwarded; it becomes Ctrl on the next key.
    if (isMac && event.key === 'Meta') return
    const clipboard = clipboardShortcut(event)
    if (clipboard !== null) {
      copySelection(clipboard === 'cut')
      return
    }
    sendInput(keyInput(event, 'down'))
  }

  const onKeyUp = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!controllingRef.current || isPasteShortcut(event)) return
    event.preventDefault()
    if ((isMac && event.key === 'Meta') || clipboardShortcut(event) !== null) return
    sendInput(keyInput(event, 'up'))
  }

  // The address bar shows the tab's URL unless the user is editing it.
  const [addressDraft, setAddressDraft] = useState<string | null>(null)
  const navigateTo = (url: string) => {
    if (api === null || url.trim() === '') return
    sendIgnored(api.request('browser.navigate', { tab: tabId, url: url.trim() }))
  }
  const historyAction = (type: 'browser.back' | 'browser.forward' | 'browser.reload') => {
    if (api !== null) sendIgnored(api.request(type, { tab: tabId }))
  }

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!controllingRef.current) return
    event.preventDefault()
    const text = event.clipboardData.getData('text')
    if (text !== '') sendInput({ kind: 'text', text })
  }

  const onCompositionEnd = (event: CompositionEvent<HTMLTextAreaElement>) => {
    if (!controllingRef.current) return
    event.preventDefault()
    if (event.data !== '') sendInput({ kind: 'text', text: event.data })
    event.currentTarget.value = ''
  }

  const stateText =
    control === 'agent'
      ? 'Agent has control'
      : control === 'you'
        ? 'You have control'
        : control === 'another'
          ? 'Another viewer has control'
          : 'Watching'

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
        <div className="flex shrink-0 items-center gap-0.5">
          {(
            [
              ['browser.back', 'Back', ArrowLeft],
              ['browser.forward', 'Forward', ArrowRight],
              ['browser.reload', 'Reload', RotateCw],
            ] as const
          ).map(([type, label, Icon]) => (
            <Tooltip key={type}>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={label}
                    disabled={!controlling}
                    onClick={() => historyAction(type)}
                  >
                    <Icon />
                  </Button>
                }
              />
              <TooltipContent>{label}</TooltipContent>
            </Tooltip>
          ))}
        </div>
        <form
          className="min-w-40 flex-1"
          onSubmit={event => {
            event.preventDefault()
            if (addressDraft !== null) navigateTo(addressDraft)
            setAddressDraft(null)
            inputRef.current?.focus()
          }}
        >
          <Input
            aria-label="Address"
            value={addressDraft ?? props.tab.url}
            disabled={!controlling}
            onChange={event => setAddressDraft(event.target.value)}
            onFocus={event => {
              setAddressDraft(props.tab.url)
              event.target.select()
            }}
            onBlur={() => setAddressDraft(null)}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                setAddressDraft(null)
                event.currentTarget.blur()
              }
            }}
            className="h-8 font-mono text-xs"
          />
        </form>
        <p className="min-w-0 truncate text-sm text-muted-foreground">
          {copyFailed ? 'Copy failed' : stateText}
        </p>
        {control === 'you' ? (
          <Button type="button" variant="outline" size="sm" onClick={props.onReleaseControl}>
            Release control
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={control === 'another'}
            onClick={props.onTakeControl}
          >
            Take control
          </Button>
        )}
      </div>
      <div ref={boxRef} className="relative min-h-0 flex-1 bg-black">
        <canvas
          ref={canvasRef}
          aria-label={`${props.tab.title} live view`}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          onPointerMove={onPointerMove}
          onPointerCancel={endPress}
          onLostPointerCapture={endPress}
          className={cn(
            'size-full touch-none object-contain outline-none',
            controlling ? 'cursor-default' : 'cursor-not-allowed',
          )}
        />
        <textarea
          ref={inputRef}
          aria-label="Browser keyboard input"
          onKeyDown={onKeyDown}
          onKeyUp={onKeyUp}
          onPaste={onPaste}
          onCompositionEnd={onCompositionEnd}
          className="absolute bottom-0 left-0 size-1 resize-none opacity-0"
        />
        {streamState === 'stopped' ? (
          <div className="absolute inset-0 grid place-items-center bg-background/90">
            <div className="flex flex-col items-center gap-3">
              <p className="text-sm text-muted-foreground">Stream stopped</p>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setStreamState('connecting')
                  setRetrySeq(value => value + 1)
                }}
              >
                Retry
              </Button>
            </div>
          </div>
        ) : streamState === 'connecting' ? (
          <div className="absolute inset-0 grid place-items-center bg-background/70 text-sm text-muted-foreground">
            Connecting…
          </div>
        ) : null}
      </div>
    </div>
  )
}
