import { ImagePicker, ChatGallery, useChatImages, type ChatImages } from './ChatImages'
import { BlobTile } from '~/components/BlobMark'
import { Generated } from '~/features/workspace/Panels'
import {
  surfaceInfo,
  draftAtom,
  isMessageOpenAtom,
  useWorkspace,
} from '~/features/workspace/workspaceState'
import type { ChatMessage, ChatSurface, Surface } from '@blob-1/contracts'
import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { MachineState } from '@typeonce/effect-machine-react'
import { ArrowDown, ArrowUp, ArrowUpRight, Maximize2 } from 'lucide-react'
import {
  Suspense,
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

import { EmptyLine, PageError } from '~/components/layout/Page'
import { Button } from '~/components/ui/button'
import { MachineAtoms } from '~/lib/runtime'
import { createPersistentMachineContext } from '~/lib/shellMachines'
import { matchCached, useChangeRefresh } from '~/lib/useBackgroundRefresh'
import { cn } from '~/lib/utils'

import { SecretRequestForm } from './SecretRequestForm'
import { WebChatEvents, type WebChatInput, WebChatMachine } from './webchatMachine'
import { webchatPageAtom } from './webchatState'

const WebChatOwner = createPersistentMachineContext(
  'webchat',
  ({ input }: { readonly input: WebChatInput }) => MachineAtoms.make(WebChatMachine, input),
)

const EDGE_PX = 120

export function WebChatPage() {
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
        <WebChatContent />
      </WebChatOwner.Provider>
    ),
  })
}

function WebChatContent() {
  const machine = WebChatOwner.useMachine()
  const send = useAtomSet(machine.send)
  const refresh = useCallback(() => send(WebChatEvents.Refresh()), [send])

  useEffect(() => {
    refresh()
  }, [refresh])
  useChangeRefresh('chat', refresh)

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <MachineState machine={machine} path="">
        {({ value, states }) => (
          <Conversation
            messages={value.messages}
            hasMore={value.hasMore}
            typingUntil={value.typingUntil}
            onLoadOlder={() => send(WebChatEvents.LoadOlder())}
            composer={{
              sentSeq: value.sentSeq,
              sending: states.Send.state.path === 'Send.Sending',
              working: value.working,
              error: value.sendError,
              onSend: (text, files) => send(WebChatEvents.Send({ text, files })),
              onEdit: () => {
                if (value.sendError !== null) send(WebChatEvents.ClearSendError())
              },
            }}
          />
        )}
      </MachineState>
    </div>
  )
}

interface ConversationProps {
  readonly messages: ReadonlyArray<ChatMessage>
  readonly hasMore: boolean
  readonly typingUntil: number | null
  readonly composer: Omit<ComposerProps, 'onResize' | 'images'>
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
  const { open } = useWorkspace()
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
    window.addEventListener('resize', keepAtEnd)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', keepAtEnd)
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
    <div
      {...images.handlers}
      ref={scrollRef}
      onScroll={onScroll}
      className="scrollbar-gutter-both scrollbar-hide flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain"
    >
      {images.dragging && (
        <div className="pointer-events-none absolute inset-2 z-20 grid place-items-center rounded-2xl border-2 border-dashed border-primary bg-background/90 text-sm font-medium">
          Drop images to attach
        </div>
      )}
      <ol
        aria-label="Messages"
        aria-live="polite"
        className="mx-auto mt-auto flex w-full max-w-2xl shrink-0 flex-col px-4 pt-6 pb-4"
      >
        {props.messages.length === 0 && !typing && (
          <li className="flex flex-col items-center gap-4 pb-3">
            <BlobTile className="size-12 rounded-[17px] shadow-lg" />
            <h1 className="text-2xl font-semibold tracking-tight">What’s on your mind?</h1>
            <div className="flex flex-wrap justify-center gap-2">
              {(['ModelCatalog', 'Schedules', 'Extensions'] as const).map(component => {
                const { Icon, label } = surfaceInfo({ component })
                return (
                  <Button
                    key={component}
                    variant="ghost"
                    className="float-bar"
                    onClick={() => open({ component })}
                  >
                    <Icon />
                    {label}
                  </Button>
                )
              })}
            </div>
          </li>
        )}
        {groupMessages(props.messages).map((group, index, groups) => (
          <Bubble
            key={group[0].id}
            messages={group}
            grouped={groups[index - 1]?.[0].bot === group[0].bot}
          />
        ))}
        {typing ? (
          <li
            aria-label="Typing"
            className={cn(
              'flex items-center gap-1 self-start rounded-2xl bg-secondary px-4 py-3.5',
              props.messages.at(-1)?.bot === true ? 'mt-1.5' : 'mt-5',
            )}
          >
            <span className="text-xs text-muted-foreground">Thinking…</span>
          </li>
        ) : null}
      </ol>
      <div className="sticky bottom-0 z-10 shrink-0">
        {scrolledUp ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-full mb-3 flex justify-center">
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label="Scroll to the newest message"
              onClick={scrollToEnd}
              className="pointer-events-auto size-9 rounded-full bg-background shadow-sm md:size-9"
            >
              <ArrowDown />
            </Button>
          </div>
        ) : null}
        <Composer images={images} {...props.composer} onResize={keepAtEnd} />
      </div>
    </div>
  )
}

function useTyping(typingUntil: number | null): boolean {
  const [now, setNow] = useState(() => Date.now() / 1000)
  useEffect(() => {
    if (typingUntil === null) return
    const wait = Math.max(0, typingUntil * 1000 - Date.now())
    const timer = window.setTimeout(() => setNow(Date.now() / 1000), wait + 50)
    return () => window.clearTimeout(timer)
  }, [typingUntil])
  return typingUntil !== null && typingUntil > now
}

type MessageGroup = readonly [ChatMessage, ...ChatMessage[]]

/** Joins consecutive bot messages sent with the same `send` group key into one bubble. */
function groupMessages(messages: readonly ChatMessage[]): MessageGroup[] {
  const groups: MessageGroup[] = []
  for (const message of messages) {
    const last = groups.at(-1)
    const previous = last?.at(-1)
    if (last && previous?.bot && message.bot && message.group && previous.group === message.group)
      groups[groups.length - 1] = [...last, message]
    else groups.push([message])
  }
  return groups
}

interface BubbleProps {
  readonly messages: MessageGroup
  readonly grouped: boolean
}

function Bubble(props: BubbleProps) {
  const [first] = props.messages
  const images = props.messages.flatMap(message => message.images ?? [])
  const content = props.messages.filter(message => message.text.trim() || message.ui)
  return (
    <li
      className={cn(
        'flex max-w-[85%] flex-col gap-1 first:mt-0',
        props.grouped ? 'mt-1.5' : 'mt-5',
        first.bot ? 'self-start items-start' : 'self-end items-end',
      )}
    >
      {images.length > 0 && <ChatGallery items={images} />}
      {content.length > 0 && (
        <div
          className={cn(
            'flex max-w-full flex-col gap-3 rounded-2xl px-4 py-2.5 text-sm leading-relaxed break-words [overflow-wrap:anywhere]',
            first.bot
              ? 'float-bar text-foreground'
              : 'bg-primary whitespace-pre-wrap text-primary-foreground shadow-sm',
          )}
        >
          {content.map(message => (
            <BubbleContent key={message.id} message={message} />
          ))}
        </div>
      )}
    </li>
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
    <SurfaceMessage id={id} ui={ui} />
  )
}

const markdownComponents: Components = {
  a: ({ node: _, children, ...props }) => (
    <a {...props} target="_blank" rel="noreferrer">
      {children}
    </a>
  ),
}

interface SurfaceMessageProps {
  readonly id: number
  readonly ui: Surface
}
function SurfaceMessage({ id, ui }: SurfaceMessageProps) {
  const { open } = useWorkspace()
  const { Icon, label } = surfaceInfo(ui)
  const displayed = useAtomValue(isMessageOpenAtom(id))
  const inline = ui.component === 'OpenUI' && (!ui.display || ui.display === 'inline') && !displayed
  return (
    <div className="mt-2 first:mt-0">
      <button
        type="button"
        onClick={() => open(ui, id)}
        aria-label={'Open ' + label}
        className={cn(
          'flex w-full items-center gap-2 rounded-lg py-1 text-left font-semibold hover:text-indigo-600',
        )}
      >
        <Icon className="size-4 shrink-0" />
        <span className="flex-1">{label}</span>
        {inline ? <Maximize2 className="size-3.5" /> : <ArrowUpRight className="size-4" />}
      </button>
      {inline && (
        <div className="mt-3 min-w-[min(240px,50vw)] overflow-x-auto pb-1">
          <Suspense fallback="Loading…">
            <Generated id={id} />
          </Suspense>
        </div>
      )}
    </div>
  )
}

interface ComposerProps {
  readonly sentSeq: number
  readonly onResize: () => void
  readonly sending: boolean
  readonly working: boolean
  readonly error: string | null
  readonly images: ChatImages
  readonly onSend: (text: string, files: readonly File[]) => void
  readonly onEdit: () => void
}

function Composer(props: ComposerProps) {
  const text = useAtomValue(draftAtom)
  const setText = useAtomSet(draftAtom)
  const { images } = props
  const canSend = (text.trim() !== '' || images.files.length > 0) && !props.sending
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const { onResize } = props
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
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      submit()
    }
  }

  return (
    <div className="px-4 pt-1 pb-4">
      <div className="mx-auto w-full max-w-2xl">
        {props.working || props.error !== null ? (
          <p
            role={props.error === null ? 'status' : 'alert'}
            className={cn(
              'mb-1.5 ml-2 w-fit rounded-xl bg-shelf/90 px-2 py-0.5 text-xs backdrop-blur-md',
              props.error === null ? 'text-muted-foreground' : 'text-destructive',
            )}
          >
            {props.error ?? 'Working on a task…'}
          </p>
        ) : null}
        {images.files.length > 0 && <ChatGallery items={images.files} remove={images.remove} />}
        <form
          onSubmit={submit}
          className="flex items-end gap-1 rounded-[20px] border border-border bg-background/95 p-1 shadow-sm backdrop-blur-md"
        >
          <ImagePicker add={images.add} />
          <textarea
            ref={inputRef}
            aria-label="Message"
            placeholder="Message Blob-1…"
            rows={1}
            value={text}
            onChange={event => {
              setText(event.target.value)
              props.onEdit()
            }}
            onKeyDown={onKeyDown}
            className="block h-[30px] max-h-48 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent px-1 py-[5px] text-sm leading-5 outline-none placeholder:text-muted-foreground"
          />
          <Button
            type="submit"
            size="icon"
            aria-label="Send"
            disabled={!canSend}
            className="size-[30px] shrink-0 rounded-full md:size-[30px]"
          >
            <ArrowUp />
          </Button>
        </form>
      </div>
    </div>
  )
}
