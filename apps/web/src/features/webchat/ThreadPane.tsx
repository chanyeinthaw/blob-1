import type { ChatMessage } from '@blob-1/contracts'
import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { MachineState } from '@typeonce/effect-machine-react'
import {
  ArrowDown,
  ArrowUpRight,
  Check,
  ChevronLeft,
  MessageSquare,
  RotateCcw,
  X,
} from 'lucide-react'
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { EmptyLine, PageError, focusRingClassName } from '~/components/layout/Page'
import { Button } from '~/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { ReplyTargetContext } from '~/features/workspace/Generated'
import { MachineAtoms } from '~/lib/runtime'
import { createPersistentMachineContext } from '~/lib/shellMachines'
import { matchCached, useChangeRefresh } from '~/lib/useBackgroundRefresh'
import { cn } from '~/lib/utils'

import { useChatImages } from './ChatImages'
import {
  Composer,
  MessageBubble,
  NewDivider,
  focusComposer,
  formatShortTime,
  useTyping,
  useUnreadStream,
} from './ChatParts'
import { threadDraftAtomFor } from './surfaceState'
import { ThreadEvents, type ThreadInput, ThreadMachine } from './threadMachine'
import { threadPageAtomFor } from './webchatState'

const ThreadOwner = createPersistentMachineContext(
  'webchat-thread',
  ({ input }: { readonly input: ThreadInput }) => MachineAtoms.make(ThreadMachine, input),
)

const EDGE_PX = 120

export interface ThreadPaneProps {
  readonly threadId: number
  readonly variant?: 'split' | 'inbox'
  readonly archived?: boolean | undefined
  readonly onClose: () => void
  readonly onOpenInChat?: (() => void) | undefined
  readonly onMarkDone?: (() => void) | undefined
  readonly onReopen?: (() => void) | undefined
}

const splitPaneClassName = 'linear-canvas flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden'
const inboxPaneClassName = 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background'

export function ThreadPane({
  threadId,
  variant = 'split',
  archived = false,
  onClose,
  onOpenInChat,
  onMarkDone,
  onReopen,
}: ThreadPaneProps) {
  const atom = threadPageAtomFor(threadId)
  const result = useAtomValue(atom)
  const retry = useAtomRefresh(atom)
  const className = variant === 'inbox' ? inboxPaneClassName : splitPaneClassName
  return matchCached(result, {
    onInitial: () => (
      <aside aria-label="Thread" className={className}>
        <ThreadHeader
          title="Thread"
          replyCount={0}
          variant={variant}
          archived={archived}
          onClose={onClose}
          onOpenInChat={onOpenInChat}
          onMarkDone={onMarkDone}
          onReopen={onReopen}
        />
        <div className="m-auto">
          <EmptyLine>Loading thread…</EmptyLine>
        </div>
      </aside>
    ),
    onFailure: failure => (
      <aside aria-label="Thread" className={className}>
        <ThreadHeader
          title="Thread"
          replyCount={0}
          variant={variant}
          archived={archived}
          onClose={onClose}
          onOpenInChat={onOpenInChat}
          onMarkDone={onMarkDone}
          onReopen={onReopen}
        />
        <div className="m-auto p-6">
          <PageError cause={failure.cause} onRetry={retry} />
        </div>
      </aside>
    ),
    onSuccess: page => (
      <aside aria-label="Thread" className={className}>
        <ThreadOwner.Provider input={{ threadId, page }} scopeKey={String(threadId)}>
          <ThreadContent
            threadId={page.starter.id}
            variant={variant}
            archived={archived}
            onClose={onClose}
            onOpenInChat={onOpenInChat}
            onMarkDone={onMarkDone}
            onReopen={onReopen}
          />
        </ThreadOwner.Provider>
      </aside>
    ),
  })
}

interface ThreadHeaderProps {
  readonly title: string
  readonly replyCount: number
  readonly variant: 'split' | 'inbox'
  readonly archived?: boolean | undefined
  readonly onClose: () => void
  readonly onOpenInChat?: (() => void) | undefined
  readonly onMarkDone?: (() => void) | undefined
  readonly onReopen?: (() => void) | undefined
}

interface ThreadHeaderActionsProps {
  readonly variant: 'split' | 'inbox'
  readonly archived: boolean
  readonly onClose: () => void
  readonly onOpenInChat?: (() => void) | undefined
  readonly onMarkDone?: (() => void) | undefined
  readonly onReopen?: (() => void) | undefined
}

function ThreadHeaderActions({
  variant,
  archived,
  onClose,
  onOpenInChat,
  onMarkDone,
  onReopen,
}: ThreadHeaderActionsProps) {
  if (variant !== 'inbox') {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Close thread"
              onClick={onClose}
              className="hidden shrink-0 md:inline-flex"
            >
              <X className="size-4" />
            </Button>
          }
        />
        <TooltipContent side="left" sideOffset={8}>
          Close thread
        </TooltipContent>
      </Tooltip>
    )
  }
  return (
    <>
      {onOpenInChat ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={onOpenInChat}
          className="h-9 shrink-0 gap-1 rounded-full px-3 text-[13px] text-muted-foreground hover:text-foreground md:h-7 md:rounded-[7px] md:px-2 md:text-xs"
        >
          <span className="hidden sm:inline">Open in chat</span>
          <span className="sm:hidden">Chat</span>
          <ArrowUpRight className="size-3.5" aria-hidden="true" />
        </Button>
      ) : null}
      {archived && onReopen ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onReopen}
          className="h-9 shrink-0 rounded-full px-3.5 text-[14px] md:h-7 md:rounded-[7px] md:px-2.5 md:text-xs"
        >
          <RotateCcw className="size-4 md:size-3.5" strokeWidth={1.75} aria-hidden="true" />
          Reopen
        </Button>
      ) : !archived && onMarkDone ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Mark as done"
                onClick={onMarkDone}
                className="shrink-0"
              >
                <Check className="size-4" strokeWidth={1.75} />
              </Button>
            }
          />
          <TooltipContent side="left" sideOffset={8}>
            Done
          </TooltipContent>
        </Tooltip>
      ) : null}
    </>
  )
}

function ThreadHeader({
  title,
  replyCount,
  variant,
  archived = false,
  onClose,
  onOpenInChat,
  onMarkDone,
  onReopen,
}: ThreadHeaderProps) {
  const countLabel =
    replyCount === 0 ? null : replyCount === 1 ? '1 reply' : `${replyCount} replies`
  return (
    <header className="flex h-[52px] shrink-0 items-center gap-1.5 border-b border-border/70 bg-background px-2 md:h-11 md:gap-2 md:px-3.5">
      <button
        type="button"
        aria-label={variant === 'inbox' ? 'Back to Inbox' : 'Back to chat'}
        onClick={onClose}
        className={cn(
          'grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:hidden',
          focusRingClassName,
        )}
      >
        <ChevronLeft className="size-5" />
      </button>
      <MessageSquare
        className="hidden size-3.5 shrink-0 text-muted-foreground md:block"
        aria-hidden="true"
      />
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <h2 className="truncate text-[17px] font-semibold tracking-[-0.01em] text-foreground md:text-[13px] md:font-medium">
          {title}
        </h2>
        {countLabel ? (
          <span className="shrink-0 text-[13px] text-muted-foreground tabular-nums md:text-xs">
            {countLabel}
          </span>
        ) : null}
      </div>
      <ThreadHeaderActions
        variant={variant}
        archived={archived}
        onClose={onClose}
        onOpenInChat={onOpenInChat}
        onMarkDone={onMarkDone}
        onReopen={onReopen}
      />
    </header>
  )
}

interface ThreadContentProps {
  readonly threadId: number
  readonly variant: 'split' | 'inbox'
  readonly archived: boolean
  readonly onClose: () => void
  readonly onOpenInChat?: (() => void) | undefined
  readonly onMarkDone?: (() => void) | undefined
  readonly onReopen?: (() => void) | undefined
}

function ThreadContent({
  threadId,
  variant,
  archived,
  onClose,
  onOpenInChat,
  onMarkDone,
  onReopen,
}: ThreadContentProps) {
  const machine = ThreadOwner.useMachine()
  const send = useAtomSet(machine.send)
  const draftAtom = threadDraftAtomFor(threadId)
  const text = useAtomValue(draftAtom)
  const setText = useAtomSet(draftAtom)
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null)
  const refresh = useCallback(() => send(ThreadEvents.Refresh()), [send])

  useEffect(() => {
    refresh()
  }, [refresh])
  useChangeRefresh('chat', refresh)

  const suggestReply = useCallback(
    (suggested: string) => {
      setText(old => (old ? `${old} ${suggested}` : suggested))
      focusComposer('thread')
    },
    [setText],
  )

  const handleReply = useCallback((message: ChatMessage) => {
    setReplyTo(message)
    focusComposer('thread')
  }, [])

  return (
    <ReplyTargetContext.Provider value={suggestReply}>
      <MachineState machine={machine} path="">
        {({ value, states }) => (
          <ThreadBody
            threadId={threadId}
            variant={variant}
            archived={archived}
            starter={value.starter}
            messages={value.messages}
            hasMore={value.hasMore}
            lastReadId={value.lastReadId}
            typingUntil={value.typingThreadId === threadId ? value.typingUntil : null}
            text={text}
            setText={setText}
            replyTo={replyTo}
            onReply={handleReply}
            onCancelReply={() => setReplyTo(null)}
            sentSeq={value.sentSeq}
            sending={states.Send.state.path === 'Send.Sending'}
            error={value.sendError}
            onClose={onClose}
            onOpenInChat={onOpenInChat}
            onMarkDone={onMarkDone}
            onReopen={onReopen}
            onLoadOlder={() => send(ThreadEvents.LoadOlder())}
            onSend={(body, files) => {
              const quoteId = replyTo?.id
              setReplyTo(null)
              send(
                quoteId === undefined
                  ? ThreadEvents.Send({ text: body, files })
                  : ThreadEvents.Send({ text: body, files, quoteId }),
              )
            }}
            onEdit={() => {
              if (value.sendError !== null) send(ThreadEvents.ClearSendError())
            }}
          />
        )}
      </MachineState>
    </ReplyTargetContext.Provider>
  )
}

interface ThreadBodyProps {
  readonly threadId: number
  readonly variant: 'split' | 'inbox'
  readonly archived: boolean
  readonly starter: ChatMessage
  readonly messages: ReadonlyArray<ChatMessage>
  readonly hasMore: boolean
  readonly lastReadId: number
  readonly typingUntil: number | null
  readonly text: string
  readonly setText: (next: string) => void
  readonly replyTo: ChatMessage | null
  readonly onReply: (message: ChatMessage) => void
  readonly onCancelReply: () => void
  readonly sentSeq: number
  readonly sending: boolean
  readonly error: string | null
  readonly onClose: () => void
  readonly onOpenInChat?: (() => void) | undefined
  readonly onMarkDone?: (() => void) | undefined
  readonly onReopen?: (() => void) | undefined
  readonly onLoadOlder: () => void
  readonly onSend: (text: string, files: readonly File[]) => void
  readonly onEdit: () => void
}

function ThreadBody(props: ThreadBodyProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  const firstId = useRef<number | null>(null)
  const heightBefore = useRef(0)
  const [scrolledUp, setScrolledUp] = useState(false)
  const images = useChatImages()
  const typing = useTyping(props.typingUntil)
  const firstUnreadId = useUnreadStream({
    threadId: props.threadId,
    messages: props.messages,
    lastReadId: props.lastReadId,
    atEnd: !scrolledUp,
    dismiss: props.variant === 'split',
    containerRef: scrollRef,
  })
  const replyCount = Math.max(props.starter.replyCount ?? 0, props.messages.length)
  const title = props.starter.threadTitle?.trim() || 'Thread'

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
      <ThreadHeader
        title={title}
        replyCount={replyCount}
        variant={props.variant}
        archived={props.archived}
        onClose={props.onClose}
        onOpenInChat={props.onOpenInChat}
        onMarkDone={props.onMarkDone}
        onReopen={props.onReopen}
      />
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          onScroll={onScroll}
          className="scrollbar-gutter-both scrollbar-hide flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain"
        >
          <div className="mx-auto flex w-full max-w-2xl shrink-0 flex-col px-4 pt-4 pb-4">
            <StarterCard starter={props.starter} replyCount={replyCount} onReply={props.onReply} />
            <ol aria-label="Thread replies" aria-live="polite" className="flex flex-col">
              {props.messages.map((message, index, items) => {
                const showNew = firstUnreadId === message.id
                return (
                  <Fragment key={message.id}>
                    {showNew ? <NewDivider /> : null}
                    <li
                      className={cn(
                        'group/msg flex max-w-[88%] flex-col gap-1 first:mt-0',
                        items[index - 1]?.bot === message.bot && !showNew ? 'mt-1.5' : 'mt-4',
                        message.bot ? 'self-start items-start' : 'self-end items-end',
                      )}
                    >
                      <MessageBubble message={message} onReply={props.onReply} />
                    </li>
                  </Fragment>
                )
              })}
            </ol>
          </div>
        </div>
        {scrolledUp ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center">
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label="Scroll to the newest reply"
              onClick={scrollToEnd}
              className="pointer-events-auto size-11 rounded-full bg-card shadow-[var(--shadow-popover)] md:size-8"
            >
              <ArrowDown />
            </Button>
          </div>
        ) : null}
      </div>
      <div className="shrink-0">
        <Composer
          text={props.text}
          setText={props.setText}
          composerName="thread"
          placeholder="Reply in thread…"
          sentSeq={props.sentSeq}
          sending={props.sending}
          typing={typing}
          error={props.error}
          images={images}
          replyTo={props.replyTo}
          onCancelReply={props.onCancelReply}
          onSend={props.onSend}
          onEdit={props.onEdit}
          onResize={keepAtEnd}
        />
      </div>
    </div>
  )
}

interface StarterCardProps {
  readonly starter: ChatMessage
  readonly replyCount: number
  readonly onReply: (message: ChatMessage) => void
}

function StarterCard({ starter, replyCount, onReply }: StarterCardProps) {
  const dividerLabel =
    replyCount === 0 ? 'Start a thread' : replyCount === 1 ? '1 reply' : `${replyCount} replies`
  return (
    <div className="mb-4 flex flex-col gap-3">
      <div className="group/msg flex flex-col gap-1.5">
        <div className="flex items-center gap-2 text-[13px] text-muted-foreground md:text-xs">
          <span className="font-medium text-foreground">{starter.bot ? 'Blob-1' : 'You'}</span>
          <span>{formatShortTime(starter.createdAt)}</span>
        </div>
        <div className="flex max-w-full flex-col items-start">
          <MessageBubble message={starter} onReply={onReply} />
        </div>
      </div>
      <div className="flex items-center gap-3 pt-1">
        <span className="shrink-0 text-[13px] font-medium text-muted-foreground md:text-xs">
          {dividerLabel}
        </span>
        <div className="h-px flex-1 bg-border/70" />
      </div>
    </div>
  )
}
