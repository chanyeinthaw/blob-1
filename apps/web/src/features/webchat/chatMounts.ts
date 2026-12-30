import { Effect, Queue, Schema, Stream } from 'effect'
import { Mount } from 'effect/ui'

import type { Mention } from './attached'

const EDGE_PX = 120
export const DEFAULT_CHAT_RATIO = 0.3
const MIN_CHAT_PX = 280
const MIN_THREAD_PX = 320
const MIN_CHAT_RATIO = 0.2
const MAX_CHAT_RATIO = 0.75
const KEYBOARD_STEP = 0.02

export function clampChatRatio(ratio: number, containerWidth: number): number {
  const minByPx = containerWidth > 0 ? MIN_CHAT_PX / containerWidth : MIN_CHAT_RATIO
  const maxByPx = containerWidth > 0 ? 1 - MIN_THREAD_PX / containerWidth : MAX_CHAT_RATIO
  const min = Math.min(Math.max(MIN_CHAT_RATIO, minByPx), 0.5)
  const max = Math.max(Math.min(MAX_CHAT_RATIO, maxByPx), min)
  return Math.min(Math.max(ratio, min), max)
}

export type ChatScrollEvent =
  | { readonly _tag: 'Scrolled'; readonly scrolledUp: boolean }
  | { readonly _tag: 'ReachedTop' }
  | { readonly _tag: 'ViewedLatest'; readonly upToId: number }

export const AttachChatScroller = Mount.makeStream(
  'AttachChatScroller',
  {
    args: {
      firstId: Schema.NullOr(Schema.Int),
      messageCount: Schema.Int,
      latestBotId: Schema.Int,
      lastReadId: Schema.Int,
      hasMore: Schema.Boolean,
      dismiss: Schema.Boolean,
      scrollToEndSeq: Schema.Int,
      /** The found message to show first instead of the newest. Read once, when it mounts. */
      targetId: Schema.NullOr(Schema.Int),
    },
  },
  (node: HTMLDivElement, initial, changes) =>
    Stream.callback<ChatScrollEvent>(
      Effect.fnUntraced(function* (queue) {
        const target =
          initial.targetId === null
            ? null
            : node.querySelector(`[data-message-id="${initial.targetId}"]`)
        let atEnd = target === null
        let scrolledUp = false
        let prevFirstId = initial.firstId
        let heightBefore = node.scrollHeight
        let hasMore = initial.hasMore
        let latestBotId = initial.latestBotId
        let markedId = initial.dismiss ? 0 : initial.lastReadId
        let lastScrollSeq = initial.scrollToEndSeq

        const tryMarkRead = () => {
          if (!atEnd || document.visibilityState !== 'visible') return
          if (node.offsetParent === null) return
          if (latestBotId <= markedId) return
          markedId = latestBotId
          Queue.offerUnsafe(queue, { _tag: 'ViewedLatest', upToId: latestBotId })
        }

        const keepAtEnd = () => {
          if (atEnd) node.scrollTop = node.scrollHeight
        }

        const onScroll = () => {
          heightBefore = node.scrollHeight
          atEnd = node.scrollHeight - node.scrollTop - node.clientHeight < EDGE_PX
          const nextUp = !atEnd
          if (nextUp !== scrolledUp) {
            scrolledUp = nextUp
            Queue.offerUnsafe(queue, { _tag: 'Scrolled', scrolledUp })
          }
          if (node.scrollTop < EDGE_PX && hasMore) {
            Queue.offerUnsafe(queue, { _tag: 'ReachedTop' })
          }
          tryMarkRead()
        }

        const observer = new MutationObserver(keepAtEnd)
        const viewport = window.visualViewport

        yield* Effect.acquireRelease(
          Effect.sync(() => {
            if (target === null) node.scrollTop = node.scrollHeight
            else target.scrollIntoView({ block: 'center' })
            heightBefore = node.scrollHeight
            node.addEventListener('scroll', onScroll, { passive: true })
            // With what stands over the message box, which gives the list more padding.
            observer.observe(node.parentElement ?? node, {
              childList: true,
              characterData: true,
              subtree: true,
              attributes: true,
              attributeFilter: ['class'],
            })
            window.addEventListener('resize', keepAtEnd)
            viewport?.addEventListener('resize', keepAtEnd)
            document.addEventListener('visibilitychange', tryMarkRead)
            window.addEventListener('focus', tryMarkRead)
            requestAnimationFrame(() => {
              keepAtEnd()
              tryMarkRead()
            })
          }),
          () =>
            Effect.sync(() => {
              node.removeEventListener('scroll', onScroll)
              observer.disconnect()
              window.removeEventListener('resize', keepAtEnd)
              viewport?.removeEventListener('resize', keepAtEnd)
              document.removeEventListener('visibilitychange', tryMarkRead)
              window.removeEventListener('focus', tryMarkRead)
            }),
        )

        yield* Stream.runForEach(changes, next =>
          Effect.sync(() => {
            hasMore = next.hasMore
            latestBotId = next.latestBotId
            if (!next.dismiss && next.lastReadId > markedId) markedId = next.lastReadId
            if (next.scrollToEndSeq !== lastScrollSeq) {
              lastScrollSeq = next.scrollToEndSeq
              atEnd = true
              node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' })
            } else if (
              prevFirstId !== null &&
              next.firstId !== null &&
              next.firstId < prevFirstId
            ) {
              node.scrollTop += node.scrollHeight - heightBefore
            } else if (atEnd) {
              node.scrollTop = node.scrollHeight
            }
            prevFirstId = next.firstId
            heightBefore = node.scrollHeight
            tryMarkRead()
          }),
        ).pipe(Effect.forkScoped)
      }),
    ),
)

/** Takes the focus when it appears, and emits when Escape is pressed. */
export const AttachSearchInput = Mount.makeStream(
  'AttachSearchInput',
  {},
  (node: HTMLInputElement) =>
    Stream.callback<{ readonly _tag: 'Escaped' }>(
      Effect.fnUntraced(function* (queue) {
        const onKeyDown = (event: KeyboardEvent) => {
          if (event.key === 'Escape') Queue.offerUnsafe(queue, { _tag: 'Escaped' })
        }
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            node.addEventListener('keydown', onKeyDown)
            node.focus()
          }),
          () => Effect.sync(() => node.removeEventListener('keydown', onKeyDown)),
        )
      }),
    ),
)

export type ComposerInputEvent =
  | { readonly _tag: 'Submitted' }
  | { readonly _tag: 'CancelledReply' }
  | { readonly _tag: 'PastedFiles'; readonly files: ReadonlyArray<File> }
  | { readonly _tag: 'Mentioning'; readonly mention: Mention | null }

/** The `@words` that end at the cursor. */
function mentionAt(node: HTMLTextAreaElement): Mention | null {
  const end = node.selectionStart
  if (end !== node.selectionEnd) return null
  const found = /(?:^|\s)@([^\s@]*)$/.exec(node.value.slice(0, end))
  if (found === null) return null
  const words = found[1] ?? ''
  return { words, start: end - words.length - 1, end }
}

function resizeTextarea(node: HTMLTextAreaElement) {
  if (node.value === '') {
    node.style.height = ''
    return
  }
  node.style.height = 'auto'
  node.style.height = `${node.scrollHeight}px`
}

export const AttachComposerInput = Mount.makeStream(
  'AttachComposerInput',
  {
    args: {
      text: Schema.String,
      hasReply: Schema.Boolean,
      focusSeq: Schema.Int,
    },
  },
  (node: HTMLTextAreaElement, initial, changes) => {
    const resize = () => resizeTextarea(node)
    return Stream.callback<ComposerInputEvent>(
      Effect.fnUntraced(function* (queue) {
        let hasReply = initial.hasReply
        let lastFocusSeq = initial.focusSeq

        const onKeyDown = (event: KeyboardEvent) => {
          if (event.key === 'Escape' && hasReply) {
            event.preventDefault()
            Queue.offerUnsafe(queue, { _tag: 'CancelledReply' })
            return
          }
          if (
            event.key === 'Enter' &&
            !event.shiftKey &&
            !event.isComposing &&
            !window.matchMedia('(any-pointer: coarse)').matches
          ) {
            event.preventDefault()
            Queue.offerUnsafe(queue, { _tag: 'Submitted' })
          }
        }

        let isMentioning = false
        const onType = () => {
          const mention = mentionAt(node)
          if (mention === null && !isMentioning) return
          isMentioning = mention !== null
          Queue.offerUnsafe(queue, { _tag: 'Mentioning', mention })
        }

        const onPaste = (event: ClipboardEvent) => {
          const list = event.clipboardData?.files
          if (!list || list.length === 0) return
          event.preventDefault()
          Queue.offerUnsafe(queue, { _tag: 'PastedFiles', files: Array.from(list) })
        }

        const mdMedia = window.matchMedia('(min-width: 768px)')

        yield* Effect.acquireRelease(
          Effect.sync(() => {
            resize()
            mdMedia.addEventListener('change', resize)
            window.addEventListener('resize', resize)
            node.addEventListener('keydown', onKeyDown)
            node.addEventListener('paste', onPaste)
            node.addEventListener('input', onType)
            node.addEventListener('click', onType)
          }),
          () =>
            Effect.sync(() => {
              mdMedia.removeEventListener('change', resize)
              window.removeEventListener('resize', resize)
              node.removeEventListener('keydown', onKeyDown)
              node.removeEventListener('paste', onPaste)
              node.removeEventListener('input', onType)
              node.removeEventListener('click', onType)
            }),
        )

        yield* Stream.runForEach(changes, next =>
          Effect.sync(() => {
            hasReply = next.hasReply
            requestAnimationFrame(resize)
            if (next.focusSeq !== lastFocusSeq) {
              lastFocusSeq = next.focusSeq
              node.focus()
            }
          }),
        ).pipe(Effect.forkScoped)
      }),
    )
  },
)

export type DropZoneEvent =
  | { readonly _tag: 'Dragging'; readonly active: boolean }
  | { readonly _tag: 'Dropped'; readonly files: ReadonlyArray<File> }

export const AttachDropZone = Mount.makeStream('AttachDropZone', {}, (node: HTMLDivElement) =>
  Stream.callback<DropZoneEvent>(
    Effect.fnUntraced(function* (queue) {
      const onDragOver = (event: DragEvent) => {
        if (!event.dataTransfer?.types.includes('Files')) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
        Queue.offerUnsafe(queue, { _tag: 'Dragging', active: true })
      }
      const onDragLeave = (event: DragEvent) => {
        if (event.relatedTarget instanceof Node && node.contains(event.relatedTarget)) return
        Queue.offerUnsafe(queue, { _tag: 'Dragging', active: false })
      }
      const onDrop = (event: DragEvent) => {
        event.preventDefault()
        Queue.offerUnsafe(queue, { _tag: 'Dragging', active: false })
        const list = event.dataTransfer?.files
        if (list && list.length > 0) {
          Queue.offerUnsafe(queue, { _tag: 'Dropped', files: Array.from(list) })
        }
      }
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          node.addEventListener('dragover', onDragOver)
          node.addEventListener('dragleave', onDragLeave)
          node.addEventListener('drop', onDrop)
        }),
        () =>
          Effect.sync(() => {
            node.removeEventListener('dragover', onDragOver)
            node.removeEventListener('dragleave', onDragLeave)
            node.removeEventListener('drop', onDrop)
          }),
      )
    }),
  ),
)

export type SplitResizeEvent =
  | { readonly _tag: 'ChangedRatio'; readonly ratio: number }
  | { readonly _tag: 'ChangedResizing'; readonly resizing: boolean }

function readSplitParentWidth(node: HTMLButtonElement) {
  const parent = node.parentElement
  if (!parent) return { left: 0, available: 0 }
  const rect = parent.getBoundingClientRect()
  return { left: rect.left, available: rect.width - 8 }
}

export const AttachSplitResize = Mount.makeStream(
  'AttachSplitResize',
  { args: { ratio: Schema.Finite } },
  (node: HTMLButtonElement, initial, changes) =>
    Stream.callback<SplitResizeEvent>(
      Effect.fnUntraced(function* (queue) {
        let ratio = initial.ratio
        let resizing = false

        const updateFromClientX = (clientX: number) => {
          const { left, available } = readSplitParentWidth(node)
          if (available <= 0) return
          const next = clampChatRatio((clientX - left - 4) / available, available)
          ratio = next
          Queue.offerUnsafe(queue, { _tag: 'ChangedRatio', ratio: next })
        }

        const onPointerDown = (event: PointerEvent) => {
          if (event.button !== 0) return
          event.preventDefault()
          node.setPointerCapture(event.pointerId)
          resizing = true
          Queue.offerUnsafe(queue, { _tag: 'ChangedResizing', resizing: true })
          updateFromClientX(event.clientX)
        }

        const onPointerMove = (event: PointerEvent) => {
          if (!resizing) return
          updateFromClientX(event.clientX)
        }

        const stopResize = (event: PointerEvent) => {
          if (!resizing) return
          if (node.hasPointerCapture(event.pointerId)) node.releasePointerCapture(event.pointerId)
          resizing = false
          Queue.offerUnsafe(queue, { _tag: 'ChangedResizing', resizing: false })
        }

        const onDblClick = () => {
          ratio = DEFAULT_CHAT_RATIO
          Queue.offerUnsafe(queue, { _tag: 'ChangedRatio', ratio: DEFAULT_CHAT_RATIO })
        }

        const onKeyDown = (event: KeyboardEvent) => {
          const { available } = readSplitParentWidth(node)
          if (event.key === 'ArrowLeft') {
            event.preventDefault()
            ratio = clampChatRatio(ratio - KEYBOARD_STEP, available)
            Queue.offerUnsafe(queue, { _tag: 'ChangedRatio', ratio })
          } else if (event.key === 'ArrowRight') {
            event.preventDefault()
            ratio = clampChatRatio(ratio + KEYBOARD_STEP, available)
            Queue.offerUnsafe(queue, { _tag: 'ChangedRatio', ratio })
          } else if (event.key === 'Home') {
            event.preventDefault()
            ratio = DEFAULT_CHAT_RATIO
            Queue.offerUnsafe(queue, { _tag: 'ChangedRatio', ratio })
          }
        }

        yield* Effect.acquireRelease(
          Effect.sync(() => {
            node.addEventListener('pointerdown', onPointerDown)
            node.addEventListener('pointermove', onPointerMove)
            node.addEventListener('pointerup', stopResize)
            node.addEventListener('pointercancel', stopResize)
            node.addEventListener('dblclick', onDblClick)
            node.addEventListener('keydown', onKeyDown)
          }),
          () =>
            Effect.sync(() => {
              node.removeEventListener('pointerdown', onPointerDown)
              node.removeEventListener('pointermove', onPointerMove)
              node.removeEventListener('pointerup', stopResize)
              node.removeEventListener('pointercancel', stopResize)
              node.removeEventListener('dblclick', onDblClick)
              node.removeEventListener('keydown', onKeyDown)
            }),
        )

        yield* Stream.runForEach(changes, next =>
          Effect.sync(() => {
            ratio = next.ratio
          }),
        ).pipe(Effect.forkScoped)
      }),
    ),
)
