import type { InboxItem } from '@blob-1/contracts'
import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { Link, useNavigate } from '@tanstack/react-router'
import { MachineState } from '@typeonce/effect-machine-react'
import {
  ArrowUp,
  Check,
  CheckCheck,
  ChevronLeft,
  CornerUpLeft,
  Inbox as InboxIcon,
  MessageSquare,
  Sparkles,
} from 'lucide-react'
import {
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

import { EmptyLine, PageError, focusRingClassName } from '~/components/layout/Page'
import { Button } from '~/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { ChatGallery } from '~/features/webchat/ChatImages'
import { SecretRequestForm } from '~/features/webchat/SecretRequestForm'
import { markdownComponents } from '~/features/webchat/WebChatPage'
import { ReplyTargetContext } from '~/features/workspace/Generated'
import { OpenUICard } from '~/features/workspace/OpenUICard'
import { MachineAtoms } from '~/lib/runtime'
import { createPersistentMachineContext } from '~/lib/shellMachines'
import { matchCached, useChangeRefresh } from '~/lib/useBackgroundRefresh'
import { cn } from '~/lib/utils'

import { InboxAttachments } from './InboxAttachments'
import { InboxEvents, type InboxInput, InboxMachine } from './inboxMachine'
import { inboxItemAtomFor, inboxPageAtom, markInboxReadAtom } from './inboxState'

const InboxOwner = createPersistentMachineContext(
  'inbox',
  ({ input }: { readonly input: InboxInput }) => MachineAtoms.make(InboxMachine, input),
)

function itemUiLabel(item: InboxItem): string | null {
  if (!item.ui) return null
  return item.ui.component === 'OpenUI' ? item.ui.title : item.ui.label
}

function itemParts(item: InboxItem) {
  const title = item.title?.trim() || null
  const body = item.text
    .replace(/[*_`~#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const uiLabel = itemUiLabel(item)
  const fallback = body || uiLabel || item.files?.[0]?.name || 'Notification'
  return {
    title,
    body,
    uiLabel,
    headline: title ?? fallback,
    subtitle: title && body ? body : null,
  }
}

function formatShortTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000) - ts)
  if (diffSec < 60) return 'now'
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`
  return new Date(ts * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function formatFullTime(ts: number): string {
  return new Date(ts * 1000).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

interface InboxPageProps {
  readonly selectedId?: number | undefined
}

export function InboxPage({ selectedId }: InboxPageProps) {
  const result = useAtomValue(inboxPageAtom)
  const retry = useAtomRefresh(inboxPageAtom)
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
      <InboxOwner.Provider input={value}>
        <InboxContent selectedId={selectedId} />
      </InboxOwner.Provider>
    ),
  })
}

interface InboxContentProps {
  readonly selectedId?: number | undefined
}

function nextIdAfterDone(items: readonly InboxItem[], doneId: number): number | null {
  const index = items.findIndex(item => item.id === doneId)
  if (index === -1) return null
  return items[index + 1]?.id ?? items[index - 1]?.id ?? null
}

function InboxContent({ selectedId }: InboxContentProps) {
  const machine = InboxOwner.useMachine()
  const navigate = useNavigate()
  const send = useAtomSet(machine.send)
  const markReadRequest = useAtomSet(markInboxReadAtom)
  const refresh = useCallback(() => send(InboxEvents.Refresh()), [send])

  useEffect(() => {
    refresh()
  }, [refresh])
  useChangeRefresh('inbox', refresh)

  const isListView = selectedId === undefined

  return (
    <MachineState machine={machine} path="">
      {({ value, states }) => {
        const listedItem =
          selectedId === undefined ? undefined : value.items.find(item => item.id === selectedId)
        const loadingOlder = states.Older.state.path === 'Older.Loading'
        const sending = states.Reply.state.path === 'Reply.Sending'

        const markDone = (id: number) => {
          const nextId = selectedId === id ? nextIdAfterDone(value.items, id) : undefined
          send(InboxEvents.MarkRead({ id }))
          markReadRequest(id)
          if (nextId === undefined) return
          if (nextId !== null) void navigate({ to: '/inbox/$id', params: { id: String(nextId) } })
          else void navigate({ to: '/inbox' })
        }

        const markAllDone = () => {
          send(InboxEvents.MarkAllRead())
          if (selectedId !== undefined) void navigate({ to: '/inbox' })
        }

        return (
          <div
            data-list-view={isListView}
            className="group/split flex min-h-0 min-w-0 flex-1 flex-row bg-background md:bg-shelf"
          >
            <aside
              className={cn(
                'min-h-0 min-w-0 flex-col md:flex md:w-[292px] md:flex-none md:border-l md:border-border md:bg-shelf lg:w-[320px]',
                isListView ? 'flex flex-1' : 'hidden',
              )}
            >
              <div className="flex h-[52px] shrink-0 items-center gap-2 border-b border-border/70 px-4 md:h-12 md:border-b-0 md:pt-2">
                <h1 className="mr-auto text-[17px] font-semibold tracking-[-0.01em] text-foreground md:text-[13px] md:font-medium md:tracking-normal">
                  Inbox
                </h1>
                {(value.unreadCount > 0 || value.items.length > 0) && (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label="Mark all done"
                          onClick={markAllDone}
                          className="-mr-2 size-11 rounded-full md:mr-0 md:size-6 md:rounded-[6px]"
                        >
                          <CheckCheck className="size-5 md:size-3.5" strokeWidth={1.75} />
                        </Button>
                      }
                    />
                    <TooltipContent>Mark all done</TooltipContent>
                  </Tooltip>
                )}
              </div>

              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain pb-[calc(1rem+var(--mobile-nav-clearance))] md:pb-2">
                {value.items.length === 0 ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-16 text-center text-[13px] text-muted-foreground">
                    <InboxIcon className="size-5 stroke-[1.5] opacity-50" aria-hidden="true" />
                    <p>All caught up</p>
                  </div>
                ) : (
                  <ul className="flex flex-col gap-0.5 px-2 py-1.5 md:py-1">
                    {value.items.map(item => (
                      <InboxRow
                        key={item.id}
                        item={item}
                        active={item.id === selectedId}
                        onMarkDone={markDone}
                      />
                    ))}
                  </ul>
                )}
                {value.hasMore && (
                  <div className="p-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={loadingOlder}
                      onClick={() => send(InboxEvents.LoadOlder())}
                      className="w-full text-muted-foreground"
                    >
                      {loadingOlder ? 'Loading…' : 'Load earlier'}
                    </Button>
                  </div>
                )}
              </div>
            </aside>

            <section className="linear-canvas flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden group-data-[list-view=true]/split:hidden md:my-2 md:mr-2 md:group-data-[list-view=true]/split:flex">
              {selectedId === undefined ? (
                <div className="m-auto flex flex-col items-center gap-2.5 px-6 text-center text-[13px] text-muted-foreground">
                  <InboxIcon className="size-9 stroke-[1.2] opacity-45" aria-hidden="true" />
                  <p className="font-medium">
                    {value.items.length === 0 ? 'All caught up' : 'No notification selected'}
                  </p>
                </div>
              ) : listedItem ? (
                <InboxDetail
                  key={listedItem.id}
                  item={listedItem}
                  sending={sending}
                  sentSeq={value.sentSeq}
                  justReplied={value.lastRepliedId === listedItem.id}
                  error={value.sendError}
                  onMarkDone={markDone}
                  onFollowUp={(quoteId, text) => send(InboxEvents.FollowUp({ quoteId, text }))}
                  onEdit={() => {
                    if (value.sendError !== null) send(InboxEvents.ClearSendError())
                  }}
                />
              ) : (
                <RemoteInboxDetail
                  id={selectedId}
                  sending={sending}
                  sentSeq={value.sentSeq}
                  justReplied={value.lastRepliedId === selectedId}
                  error={value.sendError}
                  onMarkDone={markDone}
                  onFollowUp={(quoteId, text) => send(InboxEvents.FollowUp({ quoteId, text }))}
                  onEdit={() => {
                    if (value.sendError !== null) send(InboxEvents.ClearSendError())
                  }}
                />
              )}
            </section>
          </div>
        )
      }}
    </MachineState>
  )
}

interface InboxRowMetaProps {
  readonly uiLabel: string | null
  readonly replyCount: number
}

function InboxRowMeta({ uiLabel, replyCount }: InboxRowMetaProps) {
  if (uiLabel === null && replyCount === 0) return null
  return (
    <div className="mt-1.5 flex items-center gap-2.5 text-[13px] text-muted-foreground md:mt-1 md:gap-2 md:text-[11px]">
      {uiLabel !== null && (
        <span className="inline-flex min-w-0 items-center gap-1 truncate">
          <Sparkles className="size-3.5 shrink-0 md:size-3" aria-hidden="true" />
          <span className="truncate">{uiLabel}</span>
        </span>
      )}
      {replyCount > 0 && (
        <span className="inline-flex shrink-0 items-center gap-1">
          <CornerUpLeft className="size-3.5 md:size-3" aria-hidden="true" />
          Replied
        </span>
      )}
    </div>
  )
}

interface InboxRowProps {
  readonly item: InboxItem
  readonly active: boolean
  readonly onMarkDone: (id: number) => void
}

function InboxRow({ item, active, onMarkDone }: InboxRowProps) {
  const { title, uiLabel, headline, subtitle } = itemParts(item)
  const badgeLabel = uiLabel !== null && uiLabel !== headline ? uiLabel : null

  return (
    <li className="group/row relative">
      <Link
        to="/inbox/$id"
        params={{ id: String(item.id) }}
        className={cn(
          'flex min-h-[60px] items-start rounded-[12px] px-3 py-3 transition-colors md:min-h-0 md:rounded-[8px] md:py-2',
          focusRingClassName,
          active ? 'bg-nav-active text-foreground' : 'hover:bg-accent',
        )}
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2.5 md:gap-2">
            <p
              className={cn(
                'text-[16px] leading-[22px] font-semibold text-foreground break-words [overflow-wrap:anywhere] md:text-[13px] md:leading-[18px] md:font-medium',
                title ? 'truncate' : 'line-clamp-2',
              )}
            >
              {headline}
            </p>
            <time className="shrink-0 text-[13px] text-[#87888a] tabular-nums transition-opacity group-hover/row:opacity-0 group-focus-within/row:opacity-0 md:text-[11px]">
              {formatShortTime(item.createdAt)}
            </time>
          </div>
          {subtitle && (
            <p className="mt-1 line-clamp-2 text-[14px] leading-[20px] text-muted-foreground md:mt-0.5 md:line-clamp-1 md:text-[12px] md:leading-[16px]">
              {subtitle}
            </p>
          )}
          <InboxRowMeta uiLabel={badgeLabel} replyCount={item.replyCount} />
        </div>
      </Link>
      <div className="pointer-events-none absolute top-1.5 right-1.5 opacity-0 transition-opacity group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100">
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="outline"
                size="icon-xs"
                aria-label="Mark as done"
                onClick={() => onMarkDone(item.id)}
                className="bg-card shadow-xs"
              >
                <Check className="size-3.5" strokeWidth={1.75} />
              </Button>
            }
          />
          <TooltipContent>Done</TooltipContent>
        </Tooltip>
      </div>
    </li>
  )
}

interface RemoteInboxDetailProps extends Omit<InboxDetailProps, 'item'> {
  readonly id: number
}

function RemoteInboxDetail(props: RemoteInboxDetailProps) {
  const atom = inboxItemAtomFor(props.id)
  const result = useAtomValue(atom)
  const retry = useAtomRefresh(atom)
  useChangeRefresh('inbox', retry)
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
    onSuccess: ({ item }) =>
      item ? (
        <InboxDetail {...props} key={item.id} item={item} />
      ) : (
        <div className="m-auto px-6 text-sm text-muted-foreground">Notification not found.</div>
      ),
  })
}

interface InboxDetailHeaderProps {
  readonly item: InboxItem
  readonly onMarkDone: (id: number) => void
}

function InboxDetailHeader({ item, onMarkDone }: InboxDetailHeaderProps) {
  return (
    <header className="flex h-[52px] shrink-0 items-center gap-2 border-b border-border/70 px-4 md:h-[44px] md:px-6">
      <Link
        to="/inbox"
        aria-label="Back to Inbox"
        className={cn(
          '-ml-2 grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:hidden',
          focusRingClassName,
        )}
      >
        <ChevronLeft className="size-5" strokeWidth={1.75} />
      </Link>
      <time className="mr-auto truncate text-[15px] font-medium text-muted-foreground md:text-[12px]">
        {formatFullTime(item.createdAt)}
      </time>
      {item.replyCount > 0 && (
        <Link
          to="/"
          className={cn(
            'inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[14px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:h-7 md:rounded-[7px] md:px-2 md:text-xs',
            focusRingClassName,
          )}
        >
          <MessageSquare className="size-4 md:size-3.5" strokeWidth={1.75} aria-hidden="true" />
          <span className="hidden sm:inline">View in chat</span>
          <span className="sm:hidden">Chat</span>
        </Link>
      )}
      {item.readAt === null ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onMarkDone(item.id)}
          className="h-9 rounded-full px-3.5 text-[14px] md:h-7 md:rounded-[7px] md:px-2.5 md:text-xs"
        >
          <Check className="size-4 md:size-3.5" strokeWidth={1.75} aria-hidden="true" />
          Done
        </Button>
      ) : (
        <span className="inline-flex items-center gap-1 px-1.5 text-[14px] text-muted-foreground md:text-[12px]">
          <Check className="size-4 md:size-3.5" strokeWidth={1.75} aria-hidden="true" />
          Done
        </span>
      )}
    </header>
  )
}

interface InboxDetailSurfaceProps {
  readonly id: number
  readonly ui: NonNullable<InboxItem['ui']>
}

function InboxDetailSurface({ id, ui }: InboxDetailSurfaceProps) {
  return (
    <div className="rounded-[10px] border border-border bg-card p-4 shadow-[var(--shadow-card)]">
      {ui.component === 'SecretRequest' ? (
        <SecretRequestForm ui={ui} />
      ) : (
        <OpenUICard id={id} ui={ui} />
      )}
    </div>
  )
}

interface InboxDetailBodyProps {
  readonly item: InboxItem
}

function InboxDetailBody({ item }: InboxDetailBodyProps) {
  const title = item.title?.trim() || null
  const images = item.images ?? []
  const files = item.files ?? []
  return (
    <div className="mx-auto mb-auto flex w-full max-w-[640px] shrink-0 flex-col gap-4 px-4 pt-5 pb-6 md:px-8 md:pt-6">
      {title && (
        <h1 className="text-[22px] leading-[28px] font-semibold tracking-[-0.02em] text-foreground md:text-[17px] md:leading-snug md:tracking-[-0.015em]">
          {title}
        </h1>
      )}
      {images.length > 0 && <ChatGallery items={images} />}
      {item.text.trim() !== '' && (
        <div className="chat-markdown text-[16px] leading-[1.55] break-words [overflow-wrap:anywhere] md:text-[14px] md:leading-[1.6]">
          <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
            {item.text}
          </Markdown>
        </div>
      )}
      {files.length > 0 && <InboxAttachments files={files} />}
      {item.ui && <InboxDetailSurface id={item.id} ui={item.ui} />}
    </div>
  )
}

interface InboxDetailProps {
  readonly item: InboxItem
  readonly sending: boolean
  readonly sentSeq: number
  readonly justReplied: boolean
  readonly error: string | null
  readonly onMarkDone: (id: number) => void
  readonly onFollowUp: (quoteId: number, text: string) => void
  readonly onEdit: () => void
}

function InboxDetail(props: InboxDetailProps) {
  const { item, onMarkDone } = props
  const [text, setText] = useState('')
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const seenSeq = useRef(props.sentSeq)

  useEffect(() => {
    if (seenSeq.current !== props.sentSeq) {
      seenSeq.current = props.sentSeq
      setText('')
    }
  }, [props.sentSeq])

  useLayoutEffect(() => {
    const element = inputRef.current
    if (!element || element.value !== text) return
    element.style.height = 'auto'
    element.style.height = `${element.scrollHeight}px`
  }, [text])

  const suggestReply = useCallback((suggested: string) => {
    setText(old => (old ? `${old} ${suggested}` : suggested))
    inputRef.current?.focus()
  }, [])

  const canSend = text.trim() !== '' && !props.sending

  const submit = (event?: FormEvent) => {
    event?.preventDefault()
    if (canSend) props.onFollowUp(item.id, text.trim())
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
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

  return (
    <ReplyTargetContext.Provider value={suggestReply}>
      <div className="flex min-h-0 flex-1 flex-col">
        <InboxDetailHeader item={item} onMarkDone={onMarkDone} />

        <div className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
          <InboxDetailBody item={item} />
        </div>

        <div className="shrink-0 bg-background px-4 pt-2 pb-[calc(0.75rem+var(--mobile-nav-clearance))] md:px-8 md:pt-1 md:pb-2.5">
          <div className="mx-auto w-full max-w-[640px]">
            {(props.error !== null || props.justReplied) && (
              <div className="mb-1.5 flex items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-1.5 text-[14px] shadow-[var(--shadow-card)] md:px-2 md:py-1 md:text-xs">
                {props.error !== null ? (
                  <p role="alert" className="truncate text-destructive">
                    {props.error}
                  </p>
                ) : (
                  <>
                    <span className="text-muted-foreground">Follow-up sent to chat.</span>
                    <Link to="/" className="font-medium text-primary underline underline-offset-2">
                      Open chat
                    </Link>
                  </>
                )}
              </div>
            )}
            <form
              onSubmit={submit}
              className="flex items-end gap-1 rounded-[26px] border border-border bg-card/95 p-1.5 shadow-[var(--shadow-popover)] backdrop-blur-md transition-colors focus-within:border-ring/70 md:rounded-[10px] md:bg-card md:shadow-[var(--shadow-card)] md:backdrop-blur-none"
            >
              <textarea
                ref={inputRef}
                aria-label="Follow up in chat"
                placeholder="Follow up in chat…"
                rows={1}
                value={text}
                onChange={event => {
                  setText(event.target.value)
                  props.onEdit()
                }}
                onKeyDown={onKeyDown}
                className="block min-h-11 max-h-40 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent px-2.5 py-2.5 text-base leading-[22px] outline-none placeholder:text-[#87888a] md:min-h-0 md:h-7 md:px-2 md:py-[4px] md:text-[13px] md:leading-5"
              />
              <Button
                type="submit"
                size="icon"
                aria-label="Send follow-up"
                disabled={!canSend}
                className="size-11 shrink-0 rounded-full md:size-7"
              >
                <ArrowUp />
              </Button>
            </form>
          </div>
        </div>
      </div>
    </ReplyTargetContext.Provider>
  )
}
