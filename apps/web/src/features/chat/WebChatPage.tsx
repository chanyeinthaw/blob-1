import type { ChatMessage } from '@blob-1/contracts'
import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { Link } from '@tanstack/react-router'
import { AtomMachine } from '@typeonce/effect-machine/reactivity'
import { MachineState, useMachineResult } from '@typeonce/effect-machine-react'
import { Clock, Effect } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { ArrowDown, ArrowUp, ChevronRight } from 'lucide-react'
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

import { EmptyLine, PageError } from '~/components/layout/Page.tsx'
import { Button } from '~/components/ui/button.tsx'
import { AgentAvatar } from '~/features/shell/AgentAvatar.tsx'
import { useAgentsRoot } from '~/features/shell/agentsContext.tsx'
import { MachineAtoms } from '~/lib/runtime.ts'
import { createPersistentMachineContext } from '~/lib/shellMachines.tsx'
import { matchCached, useChatEventRefresh } from '~/lib/useBackgroundRefresh.ts'
import { cn } from '~/lib/utils.ts'

import {
  PluginPanel,
  pluginPanelCardClassName,
  PluginPanelToggle,
  usePluginPanelState,
} from './PluginPanel.tsx'
import { WebChatEvents, type WebChatInput, WebChatMachine } from './webChatMachine.ts'
import { webChatAtomFor } from './webChatState.ts'

const WebChatOwner = createPersistentMachineContext(
  'webchat',
  ({ input }: { readonly input: WebChatInput; readonly scopeKey: string }) =>
    MachineAtoms.make(WebChatMachine, input),
)

const EDGE_PX = 120

interface WebChatPageProps {
  readonly agentId: string
}

export function WebChatPage(props: WebChatPageProps) {
  const atom = webChatAtomFor(props.agentId)
  const result = useAtomValue(atom)
  const retry = useAtomRefresh(atom)
  const agent = useAgentsRoot()?.agents.find(entry => entry.id === props.agentId)
  const agentName = agent?.name ?? props.agentId
  const frame = { agentId: props.agentId, agentName }

  return matchCached(result, {
    onInitial: () => (
      <ChatFrame {...frame}>
        <EmptyLine>Loading…</EmptyLine>
      </ChatFrame>
    ),
    onFailure: failure => (
      <ChatFrame {...frame}>
        <PageError cause={failure.cause} onRetry={retry} />
      </ChatFrame>
    ),
    onSuccess: page => (
      <ChatFrame {...frame}>
        <WebChatOwner.Provider input={{ agentId: props.agentId, page }} scopeKey={props.agentId}>
          <ChatBody agentId={props.agentId} />
        </WebChatOwner.Provider>
      </ChatFrame>
    ),
  })
}

interface ChatFrameProps {
  readonly agentId: string
  readonly agentName: string
  readonly children: ReactNode
}

function ChatFrame(props: ChatFrameProps) {
  const panel = usePluginPanelState(props.agentId)
  return (
    <div className="relative flex min-h-0 flex-1 max-md:h-[calc(100dvh-53px)] md:gap-2 md:pr-2">
      <section
        className={cn(pluginPanelCardClassName, 'relative z-10 flex min-w-0 flex-1 flex-col')}
      >
        <ChatHeader agentId={props.agentId} agentName={props.agentName} panel={panel} />
        <div className="flex min-h-0 flex-1 flex-col">{props.children}</div>
      </section>
      {panel.open ? <PluginPanel agentId={props.agentId} panel={panel} /> : null}
    </div>
  )
}

interface ChatHeaderProps {
  readonly agentId: string
  readonly agentName: string
  readonly panel: ReturnType<typeof usePluginPanelState>
}

function ChatHeader(props: ChatHeaderProps) {
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 z-10 bg-gradient-to-b from-background from-60% to-transparent px-4 pt-3 pb-6">
      <div className="mx-auto w-full max-w-3xl">
        <Link
          to="/settings/agents/$agentId/general"
          params={{ agentId: props.agentId }}
          aria-label={`${props.agentName} settings`}
          className="pointer-events-auto -ml-2 inline-flex max-w-full items-center gap-2.5 rounded-xl py-1.5 pr-2 pl-2 text-foreground transition-colors hover:bg-secondary"
        >
          <AgentAvatar id={props.agentId} name={props.agentName} className="size-8 rounded-lg" />
          <span className="truncate text-base font-semibold tracking-tight">{props.agentName}</span>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
        </Link>
      </div>
      <div className="absolute top-2 right-3">
        <PluginPanelToggle panel={props.panel} />
      </div>
    </div>
  )
}

function ChatBody(props: { readonly agentId: string }) {
  const machine = WebChatOwner.useMachine()
  const send = useAtomSet(machine.send)
  useEffect(() => {
    send(WebChatEvents.Refresh())
  }, [send])
  const refresh = useCallback(() => send(WebChatEvents.Refresh()), [send])
  useChatEventRefresh(props.agentId, refresh)

  const sending = AsyncResult.getOrElse(
    useMachineResult(AtomMachine.matches(machine, 'Send.Working')),
    () => false,
  )
  const [composerHeight, setComposerHeight] = useState(0)

  return (
    <MachineState machine={machine} path="">
      {({ value }) => (
        <>
          <MessageList
            messages={value.messages}
            hasMore={value.hasMore}
            typingUntil={value.typingUntil}
            composerHeight={composerHeight}
            onLoadOlder={() => send(WebChatEvents.LoadOlder())}
          />
          <Composer
            sentSeq={value.sentSeq}
            onResize={setComposerHeight}
            sending={sending}
            working={value.working}
            error={value.sendError}
            onSend={text => send(WebChatEvents.Send({ text }))}
            onEdit={() => {
              if (value.sendError !== null) send(WebChatEvents.ClearSendError())
            }}
          />
        </>
      )}
    </MachineState>
  )
}

interface MessageListProps {
  readonly messages: ReadonlyArray<ChatMessage>
  readonly hasMore: boolean
  readonly typingUntil: number | null
  readonly composerHeight: number
  readonly onLoadOlder: () => void
}

function MessageList(props: MessageListProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  const firstId = useRef<number | null>(null)
  const heightBefore = useRef(0)
  const [scrolledUp, setScrolledUp] = useState(false)
  const typing = useTyping(props.typingUntil)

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

  useLayoutEffect(() => {
    const element = scrollRef.current
    if (props.composerHeight > 0 && atEnd.current && element !== null) {
      element.scrollTop = element.scrollHeight
    }
  }, [props.composerHeight])

  useLayoutEffect(() => {
    const element = scrollRef.current
    if (typing && atEnd.current && element !== null) element.scrollTop = element.scrollHeight
  }, [typing])

  const onScroll = () => {
    const element = scrollRef.current
    if (element === null) return
    heightBefore.current = element.scrollHeight
    atEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < EDGE_PX
    setScrolledUp(!atEnd.current)
    if (element.scrollTop < EDGE_PX && props.hasMore) props.onLoadOlder()
  }

  const scrollToEnd = () => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable_both-edges]"
      >
        <ol
          aria-label="Messages"
          aria-live="polite"
          className="mx-auto flex w-full max-w-3xl flex-col px-4 pt-20 pb-4"
        >
          {props.messages.map((message, index) => (
            <Bubble
              key={message.id}
              message={message}
              grouped={props.messages[index - 1]?.bot === message.bot}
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
              <span className="typing-dot size-1.5 rounded-full bg-muted-foreground" />
              <span className="typing-dot size-1.5 rounded-full bg-muted-foreground [animation-delay:150ms]" />
              <span className="typing-dot size-1.5 rounded-full bg-muted-foreground [animation-delay:300ms]" />
            </li>
          ) : null}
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
            className="pointer-events-auto size-9 rounded-full bg-background shadow-sm md:size-9"
          >
            <ArrowDown />
          </Button>
        </div>
      ) : null}
    </div>
  )
}

const nowSeconds = () =>
  Effect.runSync(Effect.map(Clock.currentTimeMillis, millis => millis / 1000))

function useTyping(typingUntil: number | null) {
  const [now, setNow] = useState(() => nowSeconds())
  useEffect(() => {
    if (typingUntil === null) return
    const wait = Math.max(0, typingUntil * 1000 - nowSeconds() * 1000)
    const timer = window.setTimeout(() => setNow(nowSeconds()), wait + 50)
    return () => window.clearTimeout(timer)
  }, [typingUntil])
  return typingUntil !== null && typingUntil > now
}

function Bubble(props: { readonly message: ChatMessage; readonly grouped: boolean }) {
  const { message } = props
  return (
    <li
      className={cn(
        'max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed break-words [overflow-wrap:anywhere] first:mt-0',
        props.grouped ? 'mt-1.5' : 'mt-5',
        message.bot
          ? 'self-start bg-secondary text-foreground'
          : 'self-end bg-primary whitespace-pre-wrap text-primary-foreground',
      )}
    >
      {message.bot ? (
        <div className="chat-markdown">
          <Markdown remarkPlugins={[remarkGfm]}>{message.text}</Markdown>
        </div>
      ) : (
        message.text
      )}
    </li>
  )
}

interface ComposerProps {
  readonly sentSeq: number
  readonly onResize: (height: number) => void
  readonly sending: boolean
  readonly working: boolean
  readonly error: string | null
  readonly onSend: (text: string) => void
  readonly onEdit: () => void
}

function grow(input: HTMLTextAreaElement) {
  input.style.height = 'auto'
  input.style.height = `${input.scrollHeight}px`
  return input.offsetHeight
}

function Composer(props: ComposerProps) {
  const [text, setText] = useState('')
  const canSend = text.trim() !== '' && !props.sending
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const { onResize } = props
  const [submitted, setSubmitted] = useState<string | null>(null)
  const [seenSeq, setSeenSeq] = useState(props.sentSeq)

  if (seenSeq !== props.sentSeq) {
    setSeenSeq(props.sentSeq)
    if (submitted !== null && text === submitted) setText('')
    setSubmitted(null)
  }
  useLayoutEffect(() => {
    if (text === '' && inputRef.current !== null) onResize(grow(inputRef.current))
  }, [text, onResize])

  const submit = (event?: FormEvent) => {
    event?.preventDefault()
    if (canSend) {
      setSubmitted(text)
      props.onSend(text)
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      submit()
    }
  }

  return (
    <div className="shrink-0 px-4 pt-1 pb-4">
      <div className="mx-auto w-full max-w-3xl">
        {props.working || props.error !== null ? (
          <p
            role={props.error === null ? 'status' : 'alert'}
            className={cn(
              'mb-2 px-4 text-xs',
              props.error === null ? 'text-muted-foreground' : 'text-destructive',
            )}
          >
            {props.error ?? 'Working…'}
          </p>
        ) : null}
        <form
          onSubmit={submit}
          className="flex items-end gap-2 rounded-3xl border border-border bg-background p-1.5 shadow-[0_1px_4px_rgb(0_0_0/0.06),0_8px_28px_rgb(0_0_0/0.10)]"
        >
          <textarea
            ref={inputRef}
            aria-label="Message"
            placeholder="Message"
            rows={1}
            value={text}
            onChange={event => {
              setText(event.target.value)
              props.onResize(grow(event.target))
              props.onEdit()
            }}
            onKeyDown={onKeyDown}
            className="block h-9 max-h-48 flex-1 resize-none overflow-y-auto bg-transparent px-3.5 py-2 text-sm leading-5 outline-none placeholder:text-muted-foreground"
          />
          <Button
            type="submit"
            size="icon"
            aria-label="Send"
            disabled={!canSend}
            className="size-9 shrink-0 rounded-full md:size-9"
          >
            <ArrowUp />
          </Button>
        </form>
      </div>
    </div>
  )
}
