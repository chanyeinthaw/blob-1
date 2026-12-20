import type { ChatMessage } from '@blob-1/contracts'
import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { Link, useNavigate } from '@tanstack/react-router'
import { MachineState } from '@typeonce/effect-machine-react'
import { ArrowDown, ChevronRight, MessageSquare } from 'lucide-react'
import {
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

import { BlobTile } from '~/components/BlobMark'
import { EmptyLine, PageError, focusRingClassName } from '~/components/layout/Page'
import { Button } from '~/components/ui/button'
import { MachineAtoms } from '~/lib/runtime'
import { createPersistentMachineContext } from '~/lib/shellMachines'
import { matchCached, useChangeRefresh } from '~/lib/useBackgroundRefresh'
import { cn } from '~/lib/utils'

import { useChatImages } from './ChatImages'
import {
  Composer,
  type ComposerProps,
  MessageBubble,
  NewDivider,
  focusComposer,
  formatShortTime,
  markdownComponents,
  useTyping,
  useUnreadStream,
} from './ChatParts'
import { draftAtom } from './surfaceState'
import { ThreadPane } from './ThreadPane'
import { WebChatEvents, type WebChatInput, WebChatMachine } from './webchatMachine'
import { webchatPageAtom } from './webchatState'

export { markdownComponents }

const WebChatOwner = createPersistentMachineContext(
  'webchat',
  ({ input }: { readonly input: WebChatInput }) => MachineAtoms.make(WebChatMachine, input),
)

const EDGE_PX = 120
const DEFAULT_CHAT_RATIO = 0.3
const MIN_CHAT_PX = 280
const MIN_THREAD_PX = 320
const MIN_CHAT_RATIO = 0.2
const MAX_CHAT_RATIO = 0.75
const KEYBOARD_STEP = 0.02

function clampChatRatio(ratio: number, containerWidth: number): number {
  const minByPx = containerWidth > 0 ? MIN_CHAT_PX / containerWidth : MIN_CHAT_RATIO
  const maxByPx = containerWidth > 0 ? 1 - MIN_THREAD_PX / containerWidth : MAX_CHAT_RATIO
  const min = Math.min(Math.max(MIN_CHAT_RATIO, minByPx), 0.5)
  const max = Math.max(Math.min(MAX_CHAT_RATIO, maxByPx), min)
  return Math.min(Math.max(ratio, min), max)
}

export interface WebChatPageProps {
  readonly threadId?: number | undefined
}

export function WebChatPage({ threadId }: WebChatPageProps) {
  const result = useAtomValue(webchatPageAtom)
  const retry = useAtomRefresh(webchatPageAtom)
  return matchCached(result, {
    onInitial: () => (
      <div className="m-auto">
        <EmptyLine>Loading…</EmptyLine>
      </div>
    ),
    onFailure: failure => (
      <div className="m-auto p-6">
        <PageError cause={failure.cause} onRetry={retry} />
      </div>
    ),
    onSuccess: value => (
      <WebChatOwner.Provider input={value}>
        <WebChatContent threadId={threadId} />
      </WebChatOwner.Provider>
    ),
  })
}

interface WebChatContentProps {
  readonly threadId?: number | undefined
}

function WebChatContent({ threadId }: WebChatContentProps) {
  const machine = WebChatOwner.useMachine()
  const navigate = useNavigate()
  const send = useAtomSet(machine.send)
  const text = useAtomValue(draftAtom)
  const setText = useAtomSet(draftAtom)
  const splitRef = useRef<HTMLDivElement>(null)
  const [chatRatio, setChatRatio] = useState(DEFAULT_CHAT_RATIO)
  const [resizing, setResizing] = useState(false)
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null)
  const refresh = useCallback(() => send(WebChatEvents.Refresh()), [send])

  useEffect(() => {
    refresh()
  }, [refresh])
  useChangeRefresh('chat', refresh)

  const handleReply = useCallback((message: ChatMessage) => {
    setReplyTo(message)
    focusComposer('chat')
  }, [])

  const openThread = useCallback(
    (id: number) => {
      void navigate({ to: '/t/$threadId', params: { threadId: String(id) } })
    },
    [navigate],
  )

  const closeThread = useCallback(() => {
    void navigate({ to: '/' })
  }, [navigate])

  const hasThread = threadId !== undefined

  return (
    <div
      ref={splitRef}
      className={cn(
        'relative flex min-h-0 min-w-0 flex-1 md:my-2 md:mr-2',
        resizing && 'select-none',
      )}
    >
      <div
        style={hasThread ? { width: `calc((100% - 8px) * ${chatRatio})` } : undefined}
        className={cn(
          'linear-canvas relative flex min-h-0 min-w-0 flex-col overflow-hidden',
          hasThread ? 'hidden md:flex md:flex-none' : 'flex-1',
        )}
      >
        <MachineState machine={machine} path="">
          {({ value, states }) => (
            <>
              <header className="flex h-[52px] shrink-0 items-center gap-2.5 border-b border-border/70 bg-background px-4 md:hidden">
                <BlobTile className="size-6 rounded-[6px]" />
                <h1 className="mr-auto text-[17px] font-semibold tracking-[-0.01em] text-foreground">
                  Chat
                </h1>
                {value.workingTasks > 0 ? (
                  <Link
                    to="/settings/extensions"
                    className={cn(
                      'inline-flex h-8 items-center rounded-full bg-secondary px-3 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground',
                      focusRingClassName,
                    )}
                  >
                    {value.workingTasks === 1 ? '1 task' : `${value.workingTasks} tasks`}
                  </Link>
                ) : null}
              </header>
              <Conversation
                messages={value.messages}
                hasMore={value.hasMore}
                lastReadId={value.lastReadId}
                typingUntil={value.typingThreadId === null ? value.typingUntil : null}
                activeThreadId={threadId}
                onReply={handleReply}
                onOpenThread={openThread}
                onLoadOlder={() => send(WebChatEvents.LoadOlder())}
                composer={{
                  text,
                  setText,
                  composerName: 'chat',
                  placeholder: 'Message Blob-1…',
                  sentSeq: value.sentSeq,
                  sending: states.Send.state.path === 'Send.Sending',
                  workingTasks: value.workingTasks,
                  error: value.sendError,
                  replyTo,
                  onCancelReply: () => setReplyTo(null),
                  onSend: (body, files) => {
                    const quoteId = replyTo?.id
                    setReplyTo(null)
                    send(
                      quoteId === undefined
                        ? WebChatEvents.Send({ text: body, files })
                        : WebChatEvents.Send({ text: body, files, quoteId }),
                    )
                  },
                  onEdit: () => {
                    if (value.sendError !== null) send(WebChatEvents.ClearSendError())
                  },
                }}
              />
            </>
          )}
        </MachineState>
      </div>
      {hasThread ? (
        <>
          <SplitResizeHandle
            containerRef={splitRef}
            ratio={chatRatio}
            resizing={resizing}
            onRatioChange={setChatRatio}
            onResizingChange={setResizing}
          />
          <ThreadPane key={threadId} threadId={threadId} onClose={closeThread} />
        </>
      ) : null}
    </div>
  )
}

interface SplitResizeHandleProps {
  readonly containerRef: RefObject<HTMLDivElement | null>
  readonly ratio: number
  readonly resizing: boolean
  readonly onRatioChange: (ratio: number) => void
  readonly onResizingChange: (resizing: boolean) => void
}

function SplitResizeHandle({
  containerRef,
  ratio,
  resizing,
  onRatioChange,
  onResizingChange,
}: SplitResizeHandleProps) {
  const updateFromClientX = (clientX: number) => {
    const container = containerRef.current
    if (!container) return
    const rect = container.getBoundingClientRect()
    const available = rect.width - 8
    if (available <= 0) return
    onRatioChange(clampChatRatio((clientX - rect.left - 4) / available, available))
  }

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    onResizingChange(true)
    updateFromClientX(event.clientX)
  }

  const onPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    if (!resizing) return
    updateFromClientX(event.clientX)
  }

  const stopResize = (event: PointerEvent<HTMLButtonElement>) => {
    if (!resizing) return
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    onResizingChange(false)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const width = (containerRef.current?.getBoundingClientRect().width ?? 0) - 8
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      onRatioChange(clampChatRatio(ratio - KEYBOARD_STEP, width))
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      onRatioChange(clampChatRatio(ratio + KEYBOARD_STEP, width))
    } else if (event.key === 'Home') {
      event.preventDefault()
      onRatioChange(DEFAULT_CHAT_RATIO)
    }
  }

  return (
    <button
      type="button"
      aria-label="Resize chat and thread panels"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={stopResize}
      onPointerCancel={stopResize}
      onDoubleClick={() => onRatioChange(DEFAULT_CHAT_RATIO)}
      onKeyDown={onKeyDown}
      className={cn(
        'group/resize relative hidden w-2 shrink-0 cursor-col-resize items-center justify-center rounded-full border-0 bg-transparent p-0 outline-none before:absolute before:-inset-x-1 before:inset-y-0 md:flex',
        focusRingClassName,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'h-10 w-[3px] rounded-full transition-colors',
          resizing
            ? 'bg-foreground/35'
            : 'bg-transparent group-hover/resize:bg-border group-focus-visible/resize:bg-border',
        )}
      />
    </button>
  )
}

interface ConversationProps {
  readonly messages: ReadonlyArray<ChatMessage>
  readonly hasMore: boolean
  readonly lastReadId: number
  readonly typingUntil: number | null
  readonly activeThreadId: number | undefined
  readonly composer: Omit<ComposerProps, 'onResize' | 'images' | 'typing'>
  readonly onReply: (message: ChatMessage) => void
  readonly onOpenThread: (id: number) => void
  readonly onLoadOlder: () => void
}

function Conversation(props: ConversationProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  const firstId = useRef<number | null>(null)
  const heightBefore = useRef(0)
  const [scrolledUp, setScrolledUp] = useState(false)
  const images = useChatImages()
  const typing = useTyping(props.typingUntil)
  const firstUnreadId = useUnreadStream({
    threadId: null,
    messages: props.messages,
    lastReadId: props.lastReadId,
    atEnd: !scrolledUp,
    containerRef: scrollRef,
  })

  useLayoutEffect(() => {
    const element = scrollRef.current
    if (element === null) return
    const first = props.messages[0]?.id ?? null
    if (firstId.current !== null && first !== null && first < firstId.current) {
      element.scrollTop += element.scrollHeight - heightBefore.current
    } else if (atEnd.current) {
      element.scrollTop = element.scrollHeight
    }
    firstId.current = first
    heightBefore.current = element.scrollHeight
  }, [props.messages])

  const keepAtEnd = useCallback(() => {
    const element = scrollRef.current
    if (atEnd.current && element) element.scrollTop = element.scrollHeight
  }, [])

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const observer = new MutationObserver(keepAtEnd)
    observer.observe(element, { childList: true, characterData: true, subtree: true })
    const viewport = window.visualViewport
    window.addEventListener('resize', keepAtEnd)
    viewport?.addEventListener('resize', keepAtEnd)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', keepAtEnd)
      viewport?.removeEventListener('resize', keepAtEnd)
    }
  }, [keepAtEnd])

  useLayoutEffect(keepAtEnd)

  const onScroll = () => {
    const element = scrollRef.current
    if (element === null) return
    heightBefore.current = element.scrollHeight
    atEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < EDGE_PX
    setScrolledUp(!atEnd.current)
    if (element.scrollTop < EDGE_PX && props.hasMore) props.onLoadOlder()
  }

  const scrollToEnd = () => {
    const element = scrollRef.current
    element?.scrollTo({ top: element.scrollHeight, behavior: 'smooth' })
  }

  return (
    <div {...images.handlers} className="relative flex min-h-0 flex-1 flex-col">
      {images.dragging && (
        <div className="pointer-events-none absolute inset-2 z-20 grid place-items-center rounded-2xl border-2 border-dashed border-primary bg-background/90 text-sm font-medium">
          Drop images to attach
        </div>
      )}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          onScroll={onScroll}
          className="scrollbar-gutter-both scrollbar-hide flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain"
        >
          <ol
            aria-label="Messages"
            aria-live="polite"
            className="mx-auto mt-auto flex w-full max-w-2xl shrink-0 flex-col px-4 pt-6 pb-4"
          >
            {props.messages.length === 0 && !typing && (
              <li className="flex flex-col items-center gap-3 pb-4">
                <BlobTile className="size-9 rounded-[10px] shadow-[var(--shadow-card)]" />
                <h1 className="text-[20px] font-medium tracking-[-0.015em] text-foreground">
                  What’s on your mind?
                </h1>
              </li>
            )}
            {props.messages.map((message, index, items) => (
              <MessageRow
                key={message.id}
                message={message}
                grouped={items[index - 1]?.bot === message.bot}
                active={props.activeThreadId === message.id}
                showNewDivider={firstUnreadId === message.id}
                onReply={props.onReply}
                onOpenThread={props.onOpenThread}
              />
            ))}
          </ol>
        </div>
        {scrolledUp ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center">
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label="Scroll to the newest message"
              onClick={scrollToEnd}
              className="pointer-events-auto size-11 rounded-full bg-card shadow-[var(--shadow-popover)] md:size-8"
            >
              <ArrowDown />
            </Button>
          </div>
        ) : null}
      </div>
      <div className="shrink-0">
        <Composer images={images} typing={typing} {...props.composer} onResize={keepAtEnd} />
      </div>
    </div>
  )
}

interface MessageRowProps {
  readonly message: ChatMessage
  readonly grouped: boolean
  readonly active: boolean
  readonly showNewDivider: boolean
  readonly onReply: (message: ChatMessage) => void
  readonly onOpenThread: (id: number) => void
}

function MessageRow({
  message,
  grouped,
  active,
  showNewDivider,
  onReply,
  onOpenThread,
}: MessageRowProps) {
  const persisted = message.id > 0
  const hasReplies = persisted && (message.replyCount ?? 0) > 0
  const open = () => onOpenThread(message.id)

  return (
    <>
      {showNewDivider && <NewDivider />}
      <li
        className={cn(
          'group/msg flex max-w-[92%] flex-col gap-1 first:mt-0 md:max-w-[85%]',
          grouped && !showNewDivider ? 'mt-1.5' : 'mt-5',
          message.bot ? 'self-start items-start' : 'self-end items-end',
        )}
      >
        <MessageBubble message={message} onReply={onReply} onOpenThread={onOpenThread} />
        {hasReplies && <ThreadPill message={message} active={active} onClick={open} />}
      </li>
    </>
  )
}

interface ThreadPillProps {
  readonly message: ChatMessage
  readonly active: boolean
  readonly onClick: () => void
}

function ThreadPill({ message, active, onClick }: ThreadPillProps) {
  const replyCount = message.replyCount ?? 0
  const unreadCount = message.unreadCount ?? 0
  const lastReplyAt = message.lastReplyAt ?? null
  const hasUnread = unreadCount > 0
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-full border px-3 py-1 text-[13px] transition-colors md:min-h-0 md:rounded-[8px] md:px-2.5 md:py-1 md:text-xs',
        focusRingClassName,
        active
          ? 'border-primary/40 bg-accent text-foreground'
          : hasUnread
            ? 'border-destructive/35 bg-destructive/5 text-foreground hover:border-destructive/50 hover:bg-destructive/10'
            : 'border-border/70 bg-card/80 text-muted-foreground hover:border-border hover:bg-accent/70 hover:text-foreground',
      )}
    >
      {hasUnread ? (
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-destructive" />
      ) : (
        <MessageSquare className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
      )}
      {hasUnread ? (
        <span className="font-semibold text-destructive tabular-nums">{unreadCount} new</span>
      ) : null}
      <span className="font-medium text-foreground tabular-nums">
        {hasUnread ? '· ' : ''}
        {replyCount === 1 ? '1 reply' : `${replyCount} replies`}
      </span>
      {lastReplyAt !== null ? (
        <span className="truncate text-muted-foreground">· {formatShortTime(lastReplyAt)}</span>
      ) : null}
      <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
    </button>
  )
}
