import type { ChatMessage, ChatQuote, ChatSurface } from '@blob-1/contracts'
import { useAtomSet } from '@effect/atom-react'
import { Link } from '@tanstack/react-router'
import { ArrowUp, Check, Copy, CornerUpLeft, MessageSquare, X } from 'lucide-react'
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

import { focusRingClassName } from '~/components/layout/Page'
import { Button } from '~/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { OpenUICard } from '~/features/workspace/OpenUICard'
import { markChatReadAtom } from '~/lib/notifications'
import { cn } from '~/lib/utils'

import { ChatGallery, ImagePicker, type ChatImages } from './ChatImages'
import { SecretRequestForm } from './SecretRequestForm'
import { pickThinkingVerb } from './thinkingVerbs'

export function formatShortTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000) - ts)
  if (diffSec < 60) return 'now'
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`
  return new Date(ts * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function formatMessageTime(ts: number): string {
  const date = new Date(ts * 1000)
  const now = new Date()
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  if (sameDay) {
    return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  }
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

export function formatFullMessageTime(ts: number): string {
  return new Date(ts * 1000).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

export function focusComposer(name: 'chat' | 'thread') {
  document.querySelector<HTMLTextAreaElement>(`textarea[data-composer="${name}"]`)?.focus()
}

export function useTyping(typingUntil: number | null): boolean {
  const [now, setNow] = useState(() => Date.now() / 1000)
  useEffect(() => {
    if (typingUntil === null) return
    const wait = Math.max(0, typingUntil * 1000 - Date.now())
    const timer = window.setTimeout(() => setNow(Date.now() / 1000), wait + 50)
    return () => window.clearTimeout(timer)
  }, [typingUntil])
  return typingUntil !== null && typingUntil > now
}

export function NewDivider() {
  return (
    <li aria-label="New messages" className="my-3 flex items-center gap-2.5">
      <span aria-hidden="true" className="h-px flex-1 bg-destructive/40" />
      <span className="text-[11px] font-semibold tracking-wide text-destructive uppercase">
        New
      </span>
      <span aria-hidden="true" className="h-px flex-1 bg-destructive/40" />
    </li>
  )
}

interface UnreadStreamOptions {
  readonly threadId: number | null
  readonly messages: ReadonlyArray<ChatMessage>
  readonly lastReadId: number
  readonly atEnd: boolean
  readonly dismiss?: boolean
  readonly containerRef: RefObject<HTMLDivElement | null>
}

function latestBotId(messages: ReadonlyArray<ChatMessage>): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]
    if (msg && msg.bot && msg.id > 0) return msg.id
  }
  return 0
}

/** Tracks the visible New divider boundary and marks bot messages read when visible at bottom. */
export function useUnreadStream({
  threadId,
  messages,
  lastReadId,
  atEnd,
  dismiss = false,
  containerRef,
}: UnreadStreamOptions): number | null {
  const markRead = useAtomSet(markChatReadAtom)
  const [initialBoundary] = useState<number>(lastReadId)
  const markedRef = useRef<number>(dismiss ? 0 : lastReadId)
  const latest = latestBotId(messages)

  useEffect(() => {
    if (!dismiss && lastReadId > markedRef.current) markedRef.current = lastReadId
  }, [dismiss, lastReadId])

  const tryMarkRead = useCallback(() => {
    if (!atEnd || document.visibilityState !== 'visible') return
    const container = containerRef.current
    if (!container || container.offsetParent === null) return
    if (latest <= markedRef.current) return
    markedRef.current = latest
    markRead(dismiss ? { threadId, upToId: latest, dismiss: true } : { threadId, upToId: latest })
  }, [atEnd, containerRef, dismiss, latest, markRead, threadId])

  useEffect(() => {
    tryMarkRead()
    const onVisibility = () => tryMarkRead()
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('focus', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('focus', onVisibility)
    }
  }, [tryMarkRead])

  const boundary = Math.min(initialBoundary, lastReadId)
  const firstUnread = messages.find(m => m.bot && m.id > 0 && m.id > boundary)
  return firstUnread?.id ?? null
}

interface QuoteHeaderProps {
  readonly quote: ChatQuote
  readonly alignEnd: boolean
}

function QuoteHeader({ quote, alignEnd }: QuoteHeaderProps) {
  const preview = quote.title?.trim() || quote.text.replace(/\s+/g, ' ').trim() || 'Notification'
  const inner = (
    <>
      <CornerUpLeft className="size-3 shrink-0" aria-hidden="true" />
      <span className="shrink-0 font-medium text-foreground/80">
        {quote.home ? 'Inbox' : quote.bot ? 'Blob-1' : 'You'}
      </span>
      <span className="min-w-0 truncate">{preview}</span>
    </>
  )
  const className = cn(
    'flex max-w-full items-center gap-1.5 rounded-lg px-2 py-0.5 text-xs text-muted-foreground',
    alignEnd ? 'self-end' : 'self-start',
  )
  if (quote.home) {
    return (
      <Link
        to="/inbox/$id"
        params={{ id: String(quote.id) }}
        className={cn(
          className,
          'transition-colors hover:bg-accent hover:text-foreground',
          focusRingClassName,
        )}
      >
        {inner}
      </Link>
    )
  }
  return <div className={className}>{inner}</div>
}

interface MessageActionButtonProps {
  readonly label: string
  readonly onClick: () => void
  readonly children: ReactNode
}

function MessageActionButton({ label, onClick, children }: MessageActionButtonProps) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            onClick={onClick}
            className={cn(
              'grid size-7 place-items-center rounded-md text-muted-foreground/75 transition-colors hover:bg-accent hover:text-foreground md:size-6',
              focusRingClassName,
            )}
          >
            {children}
          </button>
        }
      />
      <TooltipContent side="top" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

interface CopyMessageButtonProps {
  readonly text: string
}

function CopyMessageButton({ text }: CopyMessageButtonProps) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [])

  const onCopy = () => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => setCopied(false), 1500)
    })
  }

  return (
    <MessageActionButton label={copied ? 'Copied' : 'Copy'} onClick={onCopy}>
      {copied ? (
        <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" />
      ) : (
        <Copy className="size-3.5" />
      )}
    </MessageActionButton>
  )
}

interface MessageFooterProps {
  readonly message: ChatMessage
  readonly onReply?: ((message: ChatMessage) => void) | undefined
  readonly onOpenThread?: ((id: number) => void) | undefined
}

function MessageFooter({ message, onReply, onOpenThread }: MessageFooterProps) {
  const persisted = message.id > 0
  const hasCopyableText = message.text.trim().length > 0
  const showActions = persisted && Boolean(onReply || onOpenThread || hasCopyableText)

  return (
    <div
      className={cn(
        'flex items-center gap-1.5 px-1',
        message.bot ? 'flex-row' : 'flex-row-reverse',
      )}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <time
              dateTime={new Date(message.createdAt * 1000).toISOString()}
              className="text-[11px] leading-none text-muted-foreground/75 tabular-nums select-none"
            >
              {formatMessageTime(message.createdAt)}
            </time>
          }
        />
        <TooltipContent side="bottom" sideOffset={4}>
          {formatFullMessageTime(message.createdAt)}
        </TooltipContent>
      </Tooltip>
      {showActions ? (
        <div className="flex items-center gap-0.5 transition-opacity md:opacity-0 md:group-hover/msg:opacity-100 md:group-focus-within/msg:opacity-100">
          {onReply ? (
            <MessageActionButton label="Reply" onClick={() => onReply(message)}>
              <CornerUpLeft className="size-3.5" />
            </MessageActionButton>
          ) : null}
          {onOpenThread ? (
            <MessageActionButton label="Reply in thread" onClick={() => onOpenThread(message.id)}>
              <MessageSquare className="size-3.5" />
            </MessageActionButton>
          ) : null}
          {hasCopyableText ? <CopyMessageButton text={message.text} /> : null}
        </div>
      ) : null}
    </div>
  )
}

export interface MessageBubbleProps {
  readonly message: ChatMessage
  readonly onReply?: ((message: ChatMessage) => void) | undefined
  readonly onOpenThread?: ((id: number) => void) | undefined
}

export function MessageBubble({ message, onReply, onOpenThread }: MessageBubbleProps) {
  const images = message.images ?? []
  const hasContent = Boolean(message.text.trim() || message.ui)
  return (
    <div
      className={cn('flex max-w-full flex-col gap-1', message.bot ? 'items-start' : 'items-end')}
    >
      {message.quote ? <QuoteHeader quote={message.quote} alignEnd={!message.bot} /> : null}
      {images.length > 0 && <ChatGallery items={images} />}
      {hasContent && (
        <div
          className={cn(
            'max-w-full rounded-[18px] px-4 py-2.5 text-[16px] leading-[1.48] break-words [overflow-wrap:anywhere] md:rounded-[10px] md:px-3.5 md:text-[14px] md:leading-[1.55]',
            message.bot
              ? 'border border-border bg-card text-foreground shadow-[var(--shadow-card)]'
              : 'bg-primary whitespace-pre-wrap text-primary-foreground',
          )}
        >
          <BubbleContent message={message} />
        </div>
      )}
      <MessageFooter message={message} onReply={onReply} onOpenThread={onOpenThread} />
    </div>
  )
}

interface BubbleContentProps {
  readonly message: ChatMessage
}

function BubbleContent({ message }: BubbleContentProps) {
  return (
    <div>
      {message.bot && message.text ? (
        <div className="chat-markdown">
          <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
            {message.text}
          </Markdown>
        </div>
      ) : (
        message.text
      )}
      {message.ui && <BubbleSurface id={message.id} ui={message.ui} />}
    </div>
  )
}

interface BubbleSurfaceProps {
  readonly id: number
  readonly ui: ChatSurface
}

function BubbleSurface({ id, ui }: BubbleSurfaceProps) {
  return ui.component === 'SecretRequest' ? (
    <SecretRequestForm ui={ui} />
  ) : (
    <OpenUICard id={id} ui={ui} />
  )
}

export const markdownComponents: Components = {
  a: ({ node: _, children, ...props }) => (
    <a {...props} target="_blank" rel="noreferrer">
      {children}
    </a>
  ),
}

export interface ComposerProps {
  readonly text: string
  readonly setText: (next: string) => void
  readonly composerName: 'chat' | 'thread'
  readonly placeholder: string
  readonly sentSeq: number
  readonly onResize: () => void
  readonly sending: boolean
  readonly typing: boolean
  readonly workingTasks?: number
  readonly error: string | null
  readonly images: ChatImages
  readonly replyTo?: ChatMessage | null | undefined
  readonly onCancelReply?: (() => void) | undefined
  readonly onSend: (text: string, files: readonly File[]) => void
  readonly onEdit: () => void
}

interface ComposerReplyBarProps {
  readonly message: ChatMessage
  readonly onCancel: () => void
}

function ComposerReplyBar({ message, onCancel }: ComposerReplyBarProps) {
  const preview = message.text.replace(/\s+/g, ' ').trim() || 'Attachment'
  return (
    <div className="mb-1.5 flex items-center gap-2 rounded-[10px] border border-border/70 bg-card/80 px-2.5 py-1.5 text-xs text-muted-foreground">
      <CornerUpLeft className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
      <span className="shrink-0 font-medium text-foreground">
        Replying to {message.bot ? 'Blob-1' : 'You'}
      </span>
      <span className="min-w-0 flex-1 truncate">{preview}</span>
      <button
        type="button"
        aria-label="Cancel reply"
        onClick={onCancel}
        className={cn(
          'grid size-5 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
          focusRingClassName,
        )}
      >
        <X className="size-3.5" />
      </button>
    </div>
  )
}

const VERB_INTERVAL_MS = 3000

function ThinkingVerb() {
  const [verb, setVerb] = useState(() => pickThinkingVerb())
  useEffect(() => {
    const timer = window.setInterval(() => {
      setVerb(previous => pickThinkingVerb(previous))
    }, VERB_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [])
  return `${verb}…`
}

export function Composer(props: ComposerProps) {
  const { text, setText, images, onResize } = props
  const canSend = (text.trim() !== '' || images.files.length > 0) && !props.sending
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const submitted = useRef<{ text: string; files: readonly File[] } | null>(null)
  const lastText = useRef('')
  const currentText = useRef(text)
  useEffect(() => {
    currentText.current = text
  }, [text])
  const seenSeq = useRef(props.sentSeq)

  useEffect(() => {
    if (props.error === null || !lastText.current) return
    if (!currentText.current) setText(lastText.current)
    lastText.current = ''
  }, [props.error, setText])

  useEffect(() => {
    if (seenSeq.current !== props.sentSeq) {
      seenSeq.current = props.sentSeq
      if (text === submitted.current?.text) setText('')
      if (submitted.current) images.sent(submitted.current.files)
      submitted.current = null
    }
  }, [props.sentSeq, text, setText, images])

  useLayoutEffect(() => {
    const element = inputRef.current
    if (!element || element.value !== text) return
    element.style.height = 'auto'
    element.style.height = `${element.scrollHeight}px`
    onResize()
  }, [text, onResize])

  const submit = (event?: FormEvent) => {
    event?.preventDefault()
    if (canSend) {
      submitted.current = { text, files: images.files }
      lastText.current = text
      props.onSend(text, images.files)
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape' && props.replyTo && props.onCancelReply) {
      event.preventDefault()
      props.onCancelReply()
      return
    }
    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing &&
      !window.matchMedia('(any-pointer: coarse)').matches
    ) {
      event.preventDefault()
      submit()
    }
  }

  const workingTasks = props.workingTasks ?? 0

  return (
    <div className="bg-background px-4 pt-2 pb-[calc(0.75rem+var(--mobile-nav-clearance))] md:pt-1 md:pb-2.5">
      <div className="mx-auto w-full max-w-2xl">
        {images.files.length > 0 && <ChatGallery items={images.files} remove={images.remove} />}
        {props.replyTo && props.onCancelReply ? (
          <ComposerReplyBar message={props.replyTo} onCancel={props.onCancelReply} />
        ) : null}
        <div className="mb-1 flex min-h-4 items-center justify-between gap-3 px-2 text-[13px] leading-4 md:text-xs">
          <div className="min-w-0 truncate">
            {props.error !== null ? (
              <p role="alert" className="truncate text-destructive">
                {props.error}
              </p>
            ) : props.typing ? (
              <output className="block truncate text-muted-foreground">
                <ThinkingVerb />
              </output>
            ) : null}
          </div>
          {workingTasks > 0 ? (
            <Link
              to="/settings/extensions"
              className="hidden shrink-0 text-muted-foreground transition-colors hover:text-foreground md:inline"
            >
              {workingTasks === 1 ? 'Working on 1 task' : `Working on ${workingTasks} tasks`}
            </Link>
          ) : null}
        </div>
        <form
          onSubmit={submit}
          className="flex items-end gap-1 rounded-[26px] border border-border bg-card/95 p-1.5 shadow-[var(--shadow-popover)] backdrop-blur-md transition-colors focus-within:border-ring/70 md:rounded-[10px] md:bg-card md:shadow-[var(--shadow-card)] md:backdrop-blur-none"
        >
          <ImagePicker add={images.add} />
          <textarea
            ref={inputRef}
            data-composer={props.composerName}
            aria-label={props.placeholder}
            placeholder={props.placeholder}
            rows={1}
            value={text}
            onChange={event => {
              setText(event.target.value)
              props.onEdit()
            }}
            onKeyDown={onKeyDown}
            className="block min-h-11 max-h-48 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent px-1 py-2.5 text-base leading-[22px] outline-none placeholder:text-[#87888a] md:min-h-0 md:h-7 md:py-[4px] md:text-[13px] md:leading-5"
          />
          <Button
            type="submit"
            size="icon"
            aria-label="Send"
            disabled={!canSend}
            className="size-11 shrink-0 rounded-full md:size-7"
          >
            <ArrowUp />
          </Button>
        </form>
      </div>
    </div>
  )
}
