import { ChatMessage, type ChatQuote, StoredFile } from '@blob-1/contracts'
import { Duration, Effect, Schema, Stream } from 'effect'
import { Command, Mount, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import {
  ArrowDownIcon,
  ArrowUpIcon,
  CornerUpLeftIcon,
  PaperclipIcon,
  PlusIcon,
  XIcon,
} from '~/components/icons'
import { focusRingClassName } from '~/components/layout/Page'
import { MarkdownView } from '~/components/ui/Markdown'
import { TipButton } from '~/components/ui/TipButton'
import { TextTooltip } from '~/components/ui/Tooltip'
import { buttonClass } from '~/components/ui/styles'
import { cn } from '~/lib/utils'
import { AppRoute } from '~/routes'

import { Attachments } from '~/features/files/Attachments'
import { MentionPicker } from '~/features/files/MentionPicker'
import type { Attached, Mention } from './attached'
import { PendingFilesStrip } from './ChatImages'
import { AttachComposerInput, type ComposerInputEvent } from './chatMounts'
import { FailedReply, failureKind, type Retry } from './FailedReply'
import { SecretCards } from './SecretCards'
import { BrowserCards } from '~/features/browser/BrowserCards'
import { MachineCards } from '~/features/machines/MachineCards'
import { pickThinkingVerb } from './thinkingVerbs'
import { WaitingCards } from './WaitingCards'

export const PendingChatMessage = Schema.Struct({
  ...ChatMessage.fields,
  afterId: Schema.Finite,
})
export type PendingChatMessage = typeof PendingChatMessage.Type

export function reconcilePendingMessages(
  pending: ReadonlyArray<PendingChatMessage>,
  saved: ReadonlyArray<ChatMessage>,
): ReadonlyArray<PendingChatMessage> {
  const matched = new Set<number>()
  return pending.filter(message => {
    const echo = saved.find(
      candidate =>
        candidate.id > message.afterId &&
        !candidate.bot &&
        candidate.text === message.text &&
        (candidate.threadId ?? null) === (message.threadId ?? null) &&
        !matched.has(candidate.id),
    )
    if (!echo) return true
    matched.add(echo.id)
    return false
  })
}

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

export function latestBotId(messages: ReadonlyArray<ChatMessage>): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]
    if (msg && msg.bot && msg.id > 0) return msg.id
  }
  return 0
}

export function NewDivider<M>(h: Html.H<M>) {
  return h.li
    .attrs({ 'aria-label': 'New messages' })
    .class('my-3 flex items-center gap-2.5')
    .children(
      h.span.attrs({ 'aria-hidden': 'true' }).class('h-px flex-1 bg-destructive/40'),
      h.span
        .class('text-[11px] font-semibold tracking-wide text-destructive uppercase')
        .children('New'),
      h.span.attrs({ 'aria-hidden': 'true' }).class('h-px flex-1 bg-destructive/40'),
    )
}

function QuoteHeader<M>(h: Html.H<M>, quote: ChatQuote, alignEnd: boolean) {
  const preview = quote.title?.trim() || quote.text.replace(/\s+/g, ' ').trim() || 'Notification'
  const cls = cn(
    'flex max-w-full items-center gap-1.5 rounded-lg px-2 py-0.5 text-xs text-muted-foreground',
    alignEnd ? 'self-end' : 'self-start',
  )
  const content = [
    CornerUpLeftIcon(h, { className: 'size-3 shrink-0', strokeWidth: 1.75 }),
    h.span
      .class('shrink-0 font-medium text-foreground/80')
      .children(quote.home ? 'Inbox' : quote.bot ? 'Blob-1' : 'You'),
    h.span.class('min-w-0 truncate').children(preview),
  ]
  if (quote.home) {
    return h.a
      .attrs({ href: AppRoute.InboxItem.href({ params: { id: String(quote.id) } }) })
      .class(cn(cls, 'transition-colors hover:bg-accent hover:text-foreground', focusRingClassName))
      .children(content)
  }
  return h.div.class(cls).children(content)
}

const CopyBtnMessage = UiSchema.TaggedEnum({
  Clicked: {},
  Copied: {},
  Reset: {},
})

const CopyTextCommand = Command.make(
  'webchat/CopyMessageText',
  { args: { text: Schema.String } },
  ({ text }) =>
    Effect.tryPromise(() => navigator.clipboard.writeText(text)).pipe(
      Effect.match({
        onSuccess: () => CopyBtnMessage.Copied(),
        onFailure: () => CopyBtnMessage.Reset(),
      }),
    ),
)

const ResetCopyCommand = Command.make('webchat/ResetCopyState', { mode: 'switch' }, () =>
  Effect.sleep(Duration.millis(1500)).pipe(Effect.as(CopyBtnMessage.Reset())),
)

const CopyMessageButton = Html.component({
  name: 'CopyMessageButton',
  props: Schema.Struct({ text: Schema.String }),
  model: Schema.Struct({ copied: Schema.Boolean }),
  message: CopyBtnMessage,
}).make({
  init: () => ({ copied: false }),
  update: {
    Clicked: $ => $.run(CopyTextCommand.make({ text: $.props.text })),
    Copied: $ => $.set({ copied: true }).run(ResetCopyCommand.make()),
    Reset: () => ({ copied: false }),
  },
  view: (h, model) =>
    TipButton(h, {
      props: {
        tip: model.copied ? 'Copied' : 'Copy',
        ariaLabel: model.copied ? 'Copied' : 'Copy',
        icon: model.copied ? 'check' : 'copy',
        variant: 'ghost',
        size: 'icon-xs',
        className:
          'grid size-7 place-items-center rounded-md text-muted-foreground/75 transition-colors hover:bg-accent hover:text-foreground md:size-6',
        iconClassName: model.copied
          ? 'size-3.5 text-emerald-600 dark:text-emerald-400'
          : 'size-3.5',
        side: 'top',
        sideOffset: 6,
      },
      onEmit: { Clicked: () => CopyBtnMessage.Clicked() },
    }),
})

function renderMessageContent<M>(h: Html.H<M>, message: ChatMessage) {
  if (!message.text.trim()) return null

  return h.div
    .class(
      cn(
        'max-w-full rounded-[21px] px-4 py-2.5 text-[16px] leading-[1.48] break-words [overflow-wrap:anywhere] md:rounded-[10px] md:px-3.5 md:text-[14px] md:leading-[1.55]',
        message.bot
          ? 'bg-[#f0f0f3] text-foreground md:border md:border-border md:bg-card md:shadow-[var(--shadow-card)]'
          : 'bg-primary whitespace-pre-wrap text-primary-foreground',
      ),
    )
    .children(message.bot ? MarkdownView(h, message.text) : message.text)
}

function renderMessageActions<M>(
  h: Html.H<M>,
  message: ChatMessage,
  onReply?: (message: ChatMessage) => M,
  onOpenThread?: (id: number) => M,
) {
  const hasCopyableText = message.text.trim().length > 0
  if (message.id <= 0 || (!onReply && !onOpenThread && !hasCopyableText)) return null

  return h.div
    .class(
      'flex items-center gap-0.5 transition-opacity md:opacity-0 md:group-hover/msg:opacity-100 md:group-focus-within/msg:opacity-100',
    )
    .children(
      onReply
        ? TipButton(h, {
            key: `reply-${message.id}`,
            props: {
              tip: 'Reply',
              ariaLabel: 'Reply',
              icon: 'corner-up-left',
              variant: 'ghost',
              size: 'icon-xs',
              className:
                'grid size-7 place-items-center rounded-md text-muted-foreground/75 transition-colors hover:bg-accent hover:text-foreground md:size-6',
              iconClassName: 'size-3.5',
              side: 'top',
              sideOffset: 6,
            },
            onEmit: { Clicked: () => onReply(message) },
          })
        : null,
      onOpenThread
        ? TipButton(h, {
            key: `thread-${message.id}`,
            props: {
              tip: 'Reply in thread',
              ariaLabel: 'Reply in thread',
              icon: 'message-square',
              variant: 'ghost',
              size: 'icon-xs',
              className:
                'grid size-7 place-items-center rounded-md text-muted-foreground/75 transition-colors hover:bg-accent hover:text-foreground md:size-6',
              iconClassName: 'size-3.5',
              side: 'top',
              sideOffset: 6,
            },
            onEmit: { Clicked: () => onOpenThread(message.id) },
          })
        : null,
      hasCopyableText
        ? CopyMessageButton(h, {
            key: `copy-${message.id}`,
            props: { text: message.text },
          })
        : null,
    )
}

export function MessageBubble<M>(
  h: Html.H<M>,
  options: {
    readonly message: ChatMessage
    readonly onReply?: ((message: ChatMessage) => M) | undefined
    readonly onOpenThread?: ((id: number) => M) | undefined
    /** What answering this failed reply again would send, for the latest one. */
    readonly retry?: typeof Retry.Type | null | undefined
  },
) {
  const { message, onReply, onOpenThread } = options
  const images = message.images ?? []
  const files = message.files ?? []
  const failed = failureKind(message)
  if (failed !== undefined) {
    return FailedReply(h, {
      key: `failed-${message.id}`,
      props: {
        message,
        kind: failed,
        time: formatMessageTime(message.createdAt),
        retry: options.retry ?? null,
      },
    })
  }

  return h.div
    .class(cn('flex max-w-full flex-col gap-1', message.bot ? 'items-start' : 'items-end'))
    .children(
      message.quote ? QuoteHeader(h, message.quote, !message.bot) : null,
      images.length + files.length > 0
        ? h.div.class(cn('max-w-full', files.length > 0 && 'w-[320px]')).children(
            Attachments(h, {
              key: `files-${message.id}`,
              props: { images, files, atEnd: !message.bot },
            }),
          )
        : null,
      renderMessageContent(h, message),
      h.div
        .class(cn('flex items-center gap-1.5 px-1', message.bot ? 'flex-row' : 'flex-row-reverse'))
        .children(
          TextTooltip(h, {
            key: `time-${message.id}`,
            props: {
              label: formatMessageTime(message.createdAt),
              tip: formatFullMessageTime(message.createdAt),
              dateTime: new Date(message.createdAt * 1000).toISOString(),
              className:
                'cursor-default border-0 bg-transparent p-0 text-[11px] leading-none text-muted-foreground/75 tabular-nums select-none',
              side: 'bottom',
              sideOffset: 4,
            },
          }),
          renderMessageActions(h, message, onReply, onOpenThread),
        ),
    )
}

const ThinkingMessage = UiSchema.TaggedEnum({
  Ticked: {},
})

export const ThinkingIndicator = Html.component({
  name: 'ThinkingIndicator',
  model: Schema.Struct({ verb: Schema.String }),
  message: ThinkingMessage,
}).make({
  init: () => ({ verb: pickThinkingVerb() }),
  update: {
    Ticked: $ => ({ verb: pickThinkingVerb($.model.verb) }),
  },
  subscriptions: () => [
    Subscription.make(
      'thinking-verb',
      Stream.tick('3 seconds').pipe(Stream.as(ThinkingMessage.Ticked())),
    ),
  ],
  view: (h, model) =>
    h.output.class('block truncate text-muted-foreground').children(`${model.verb}…`),
})

export interface ChatComposerViewOptions<M> {
  readonly composerName: 'chat' | 'thread' | 'inbox' | 'file'
  readonly placeholder: string
  readonly text: string
  readonly files: ReadonlyArray<Attached>
  readonly mention: Mention | null
  readonly sending: boolean
  readonly typing: boolean
  readonly workingTasks?: number | undefined
  readonly error: string | null
  /** Where what waits for the owner shows: a phone has no main chat beside a thread. */
  readonly pills?: 'always' | 'phone' | undefined
  /** Whether a phone shows what waits for the owner over the box. */
  readonly waiting?: boolean | undefined
  readonly replyTo: ChatMessage | null
  readonly focusSeq: number
  readonly scrolledUp?: boolean | undefined
  readonly scrollToEndLabel?: string | undefined
  readonly onScrollToEnd?: M | undefined
  readonly onInput: (value: string) => M
  readonly onFilesChosen: (files: ReadonlyArray<File>) => M
  readonly onRemoveFile: (index: number) => M
  readonly onMention: (mention: Mention | null) => M
  readonly onMentioned: (file: StoredFile) => M
  readonly onCancelReply: M
  readonly onSubmit: M
  readonly onComposerEvent: (event: ComposerInputEvent) => M
}

function renderReplyBar<M>(h: Html.H<M>, replyTo: ChatMessage | null, onCancelReply: M) {
  if (replyTo === null) return null
  const replyPreview = replyTo.text.replace(/\s+/g, ' ').trim() || 'Attachment'
  return h.div
    .class(
      'pointer-events-auto flex items-center gap-2 rounded-full border border-border/80 bg-card/90 px-3 py-1.5 text-xs text-muted-foreground shadow-[var(--shadow-card)] backdrop-blur-md md:rounded-[10px] md:px-2.5',
    )
    .children(
      CornerUpLeftIcon(h, { className: 'size-3.5 shrink-0 text-primary' }),
      h.span
        .class('shrink-0 font-medium text-foreground')
        .children(`Replying to ${replyTo.bot ? 'Blob-1' : 'You'}`),
      h.span.class('min-w-0 flex-1 truncate').children(replyPreview),
      h.button
        .attrs({ type: 'button', 'aria-label': 'Cancel reply' })
        .class(
          cn(
            'grid size-5 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:rounded',
            focusRingClassName,
          ),
        )
        .on('click', onCancelReply)
        .children(XIcon(h, { className: 'size-3.5' })),
    )
}

function renderComposerStatus<M>(
  h: Html.H<M>,
  error: string | null,
  typing: boolean,
  workingTasks: number,
) {
  const hasLeft = error !== null || typing
  if (!hasLeft && workingTasks === 0) return null
  return h.div
    .class('flex items-center justify-between gap-2 px-1 text-[13px] leading-4 md:text-xs')
    .children(
      hasLeft
        ? h.div
            .class(
              'pointer-events-auto min-w-0 truncate rounded-full border border-border/70 bg-card/90 px-2.5 py-1 shadow-[var(--shadow-card)] backdrop-blur-md',
            )
            .children(
              error !== null
                ? h.p.attrs({ role: 'alert' }).class('truncate text-destructive').children(error)
                : ThinkingIndicator(h, { key: 'thinking' }),
            )
        : h.div,
      workingTasks > 0
        ? h.span
            .class(
              'pointer-events-auto hidden shrink-0 rounded-full border border-border/70 bg-card/90 px-2.5 py-1 text-muted-foreground shadow-[var(--shadow-card)] backdrop-blur-md md:inline-flex',
            )
            .children(workingTasks === 1 ? 'Working on 1 task' : `Working on ${workingTasks} tasks`)
        : null,
    )
}

/** `--composer-extra` is room for what else stands over the composer. */
export function floatingComposerPaddingClass(hasReply: boolean, hasFiles: boolean): string {
  if (hasReply && hasFiles)
    return 'pb-[calc(11.5rem+var(--mobile-nav-clearance)+var(--composer-extra,0px)+var(--waiting,0px))] md:pb-[calc(11rem+var(--composer-extra,0px)+var(--waiting,0px))]'
  if (hasFiles)
    return 'pb-[calc(9.5rem+var(--mobile-nav-clearance)+var(--composer-extra,0px)+var(--waiting,0px))] md:pb-[calc(9rem+var(--composer-extra,0px)+var(--waiting,0px))]'
  if (hasReply)
    return 'pb-[calc(8rem+var(--mobile-nav-clearance)+var(--composer-extra,0px)+var(--waiting,0px))] md:pb-[calc(7rem+var(--composer-extra,0px)+var(--waiting,0px))]'
  return 'pb-[calc(5.75rem+var(--mobile-nav-clearance)+var(--composer-extra,0px)+var(--waiting,0px))] md:pb-[calc(5rem+var(--composer-extra,0px)+var(--waiting,0px))]'
}

export function ChatComposerView<M>(h: Html.H<M>, options: ChatComposerViewOptions<M>) {
  const canSend = (options.text.trim() !== '' || options.files.length > 0) && !options.sending
  const workingTasks = options.workingTasks ?? 0

  return h.div
    .class(
      'phone-veil pointer-events-none absolute inset-x-0 bottom-0 z-10 px-4 pt-2 pb-[calc(0.5rem+var(--mobile-nav-clearance))] md:pb-3',
    )
    .children(
      h.div.class('mx-auto flex w-full max-w-2xl flex-col gap-1.5').children(
        options.scrolledUp && options.onScrollToEnd !== undefined
          ? h.div.class('flex justify-end md:justify-center').children(
              h.button
                .attrs({
                  type: 'button',
                  'aria-label': options.scrollToEndLabel ?? 'Scroll to the newest message',
                })
                .class(
                  buttonClass({
                    variant: 'outline',
                    size: 'icon',
                    className:
                      'pointer-events-auto size-9 rounded-full bg-card/90 shadow-[var(--shadow-popover)] backdrop-blur-md md:size-8 md:rounded-full',
                  }),
                )
                .on('click', options.onScrollToEnd)
                .children(ArrowDownIcon(h, { className: 'size-4' })),
            )
          : null,
        renderComposerStatus(h, options.error, options.typing, workingTasks),
        options.pills === undefined
          ? null
          : h.div
              .attrs({ 'data-pills': '' })
              .class(cn('flex flex-col gap-1.5', options.pills === 'phone' && 'md:hidden'))
              .children(
                SecretCards(h, { key: 'secrets' }),
                BrowserCards(h, { key: 'browser' }),
                MachineCards(h, { key: 'machines' }),
              ),
        options.waiting === true ? WaitingCards(h, { key: 'waiting' }) : null,
        options.files.length > 0
          ? h.div
              .class(
                'pointer-events-auto rounded-[14px] border border-border/80 bg-card/90 shadow-[var(--shadow-card)] backdrop-blur-md md:rounded-[10px]',
              )
              .children(
                PendingFilesStrip(h, {
                  files: options.files,
                  sending: options.sending,
                  onRemove: options.onRemoveFile,
                }),
              )
          : null,
        renderReplyBar(h, options.replyTo, options.onCancelReply),
        options.mention === null
          ? null
          : MentionPicker(h, {
              key: 'mention',
              props: { words: options.mention.words },
              onEmit: {
                Picked: ({ file }) => options.onMentioned(file),
                Closed: () => options.onMention(null),
              },
            }),
        h.form
          .class(
            'pointer-events-auto flex items-end gap-1 rounded-[28px] border border-black/[0.09] bg-card/80 p-1.5 shadow-[var(--shadow-popover)] backdrop-blur-md transition-colors focus-within:border-ring/70 md:rounded-[12px]',
          )
          .on('submit', options.onSubmit)
          .children(
            h.label
              .attrs({ 'aria-label': 'Attach files' })
              .class(
                buttonClass({
                  variant: 'ghost',
                  size: 'icon',
                  className:
                    'size-11 shrink-0 cursor-pointer rounded-full text-muted-foreground md:size-7 md:rounded-[7px]',
                }),
              )
              .children(
                PlusIcon(h, { className: 'size-[22px] text-foreground md:hidden', strokeWidth: 2 }),
                PaperclipIcon(h, { className: 'hidden size-3.5 md:block', strokeWidth: 1.75 }),
                h.input
                  .attrs({
                    type: 'file',
                    multiple: '',
                  })
                  .class('sr-only')
                  .value('')
                  .on('change', ({ files }) => options.onFilesChosen(files)),
              ),
            h.textarea
              .attrs({
                'data-composer': options.composerName,
                'aria-label': options.placeholder,
                placeholder: options.placeholder,
                rows: '1',
              })
              .value(options.text)
              .class(
                'block h-11 max-h-48 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent px-1 py-[11px] text-base leading-[22px] outline-none placeholder:text-[#87888a] md:h-7 md:py-[4px] md:text-[13px] md:leading-5',
              )
              .on('input', ({ value }) => options.onInput(value))
              .onMount(
                AttachComposerInput({
                  text: options.text,
                  hasReply: options.replyTo !== null,
                  focusSeq: options.focusSeq,
                }).pipe(Mount.map(options.onComposerEvent)),
              ),
            h.button
              .attrs({ type: 'submit', 'aria-label': 'Send' })
              .disabled(!canSend)
              .class(
                buttonClass({
                  size: 'icon',
                  className: 'size-11 shrink-0 rounded-full md:size-7 md:rounded-[7px]',
                }),
              )
              .children(ArrowUpIcon(h, { className: 'size-4 md:size-3.5', strokeWidth: 2 })),
          ),
      ),
    )
}
