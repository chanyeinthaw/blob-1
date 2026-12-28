import { type ChatMessage, InboxItem } from '@blob-1/contracts'
import { Mount } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { ChevronLeftIcon, InboxIcon } from '~/components/icons'
import { PageError, focusRingClassName } from '~/components/layout/Page'
import { MarkdownView } from '~/components/ui/Markdown'
import { ChatImageGallery } from '~/features/webchat/ChatImages'
import { ChatComposerView, floatingComposerPaddingClass } from '~/features/webchat/ChatParts'
import {
  AttachDropZone,
  type ComposerInputEvent,
  type DropZoneEvent,
} from '~/features/webchat/chatMounts'
import { ThreadPane } from '~/features/webchat/ThreadPane'
import { cn } from '~/lib/utils'
import { AppRoute } from '~/routes'
import type { Attached, Mention } from '~/features/webchat/attached'
import { Attachments } from '~/features/files/Attachments'
import { InboxMessage } from './inboxMessages'
import { renderItemActions } from './inboxActions'

function formatFullTime(ts: number): string {
  return new Date(ts * 1000).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

export function renderInboxDetailPane(
  h: Html.H<typeof InboxMessage.Type>,
  model: {
    readonly remoteStatus: 'idle' | 'loading' | 'ready' | 'error'
    readonly remoteError: string | null
    readonly followUpText: string
    readonly followUpMention: Mention | null
    readonly followUpFocusSeq: number
    readonly followUpSending: boolean
    readonly followUpError: string | null
    readonly followUpFiles: ReadonlyArray<Attached>
    readonly followUpDragging: boolean
    readonly followUps: ReadonlyArray<ChatMessage>
    readonly hasItems: boolean
  },
  selectedId: number | undefined,
  selectedItem: InboxItem | null,
) {
  let body
  if (selectedId === undefined && !model.hasItems) {
    body = null
  } else if (selectedId === undefined) {
    body = h.div
      .class(
        'm-auto flex flex-col items-center gap-2 px-6 text-center text-[13px] text-muted-foreground',
      )
      .children(
        InboxIcon(h, { className: 'size-5 opacity-45', strokeWidth: 1.5 }),
        h.p.children('Select an item to read'),
      )
  } else if (selectedItem !== null) {
    body =
      selectedItem.kind === 'thread'
        ? ThreadPane(h, {
            key: `inbox-thread-${selectedItem.id}`,
            props: {
              threadId: selectedItem.id,
              variant: 'inbox',
              archived: Boolean(selectedItem.archived),
              showOpenInChat: true,
              showMarkDone: true,
              showReopen: true,
            },
            onEmit: {
              Closed: () => InboxMessage.ClosedDetail(),
              OpenedInChat: () => InboxMessage.OpenedThreadInChat({ id: selectedItem.id }),
              MarkedDone: () => InboxMessage.MarkedDone({ id: selectedItem.id }),
              Reopened: () => InboxMessage.ReopenedItem({ id: selectedItem.id }),
            },
          })
        : renderNotificationDetail(h, selectedItem, model)
  } else if (model.remoteStatus === 'error') {
    body = h.div
      .class('m-auto p-6')
      .children(
        PageError(
          h,
          model.remoteError ?? 'Failed to load notification',
          InboxMessage.RetryRemote({ id: selectedId }),
        ),
      )
  } else if (model.remoteStatus === 'loading') {
    body = null
  } else {
    body = h.div
      .class('m-auto px-6 text-sm text-muted-foreground')
      .children('Notification not found.')
  }

  return h.div
    .class(
      cn(
        'flex min-h-0 min-w-0 flex-1 flex-col bg-background',
        selectedId === undefined ? 'hidden md:flex' : 'flex',
      ),
    )
    .children(body)
}

function renderNotificationHeader(h: Html.H<typeof InboxMessage.Type>, item: InboxItem) {
  return h.header
    .class(
      'flex h-16 shrink-0 items-center gap-2 border-border/70 px-4 md:h-[44px] md:border-b md:px-6',
    )
    .children(
      h.a
        .attrs({ href: AppRoute.Inbox.href(), 'aria-label': 'Back to Inbox' })
        .class(
          cn(
            '-ml-2 grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:hidden',
            focusRingClassName,
          ),
        )
        .children(ChevronLeftIcon(h, { className: 'size-5', strokeWidth: 1.75 })),
      h.time
        .class('mr-auto truncate text-[15px] font-medium text-muted-foreground md:text-[12px]')
        .children(formatFullTime(item.createdAt)),
      h.div.class('flex items-center gap-2 md:hidden').children(renderItemActions(h, item)),
    )
}

/** The follow-ups already sent about a notification. */
function renderFollowUps(
  h: Html.H<typeof InboxMessage.Type>,
  messages: ReadonlyArray<ChatMessage>,
) {
  if (messages.length === 0) return null
  return h.ol
    .attrs({ 'aria-label': 'Follow-ups' })
    .class('flex flex-col items-end gap-3')
    .children(
      messages.map(message => {
        const images = message.images ?? []
        return h.li
          .key(String(message.id))
          .class('flex max-w-[88%] flex-col items-end gap-1')
          .children(
            images.length > 0
              ? ChatImageGallery(h, { key: `follow-img-${message.id}`, props: { images } })
              : null,
            message.text.trim() !== ''
              ? h.p
                  .class(
                    'rounded-2xl rounded-br-sm bg-primary px-3.5 py-2 text-[15px] whitespace-pre-wrap text-primary-foreground [overflow-wrap:anywhere] md:text-[13px]',
                  )
                  .children(message.text)
              : null,
            h.time
              .class('px-1 text-[11px] text-muted-foreground/75 tabular-nums')
              .children(formatFullTime(message.createdAt)),
          )
      }),
    )
}

function renderNotificationDetail(
  h: Html.H<typeof InboxMessage.Type>,
  item: InboxItem,
  model: {
    readonly followUpText: string
    readonly followUpMention: Mention | null
    readonly followUpFocusSeq: number
    readonly followUpSending: boolean
    readonly followUpError: string | null
    readonly followUpFiles: ReadonlyArray<Attached>
    readonly followUpDragging: boolean
    readonly followUps: ReadonlyArray<ChatMessage>
  },
) {
  const title = item.title?.trim() || null
  const images = item.images ?? []
  const files = item.files ?? []
  return h.div
    .class('relative flex min-h-0 flex-1 flex-col')
    .onMount(AttachDropZone().pipe(Mount.map(mapDropEvent)))
    .children(
      model.followUpDragging
        ? h.div
            .class(
              'pointer-events-none absolute inset-2 z-20 grid place-items-center rounded-2xl border-2 border-dashed border-primary bg-background/90 text-sm font-medium',
            )
            .children('Drop files to attach')
        : null,
      renderNotificationHeader(h, item),
      h.div
        .class(
          'scrollbar-gutter-both flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain',
        )
        .children(
          h.div
            .class(
              cn(
                'mx-auto mb-auto flex w-full max-w-[640px] shrink-0 flex-col gap-4 px-4 pt-5 md:px-8 md:pt-6',
                floatingComposerPaddingClass(false, model.followUpFiles.length > 0),
              ),
            )
            .children(
              title
                ? h.h1
                    .class(
                      'text-[22px] leading-[28px] font-semibold tracking-[-0.02em] text-foreground md:text-[17px] md:leading-snug md:tracking-[-0.015em]',
                    )
                    .children(title)
                : null,
              images.length > 0
                ? ChatImageGallery(h, { key: `inbox-img-${item.id}`, props: { images } })
                : null,
              item.text.trim() !== ''
                ? MarkdownView(
                    h,
                    item.text,
                    'text-[16px] leading-[1.55] break-words [overflow-wrap:anywhere] md:text-[14px] md:leading-[1.6]',
                  )
                : null,
              files.length > 0
                ? Attachments(h, { key: `inbox-files-${item.id}`, props: { files } })
                : null,
              renderFollowUps(h, model.followUps),
            ),
        ),
      ChatComposerView(h, {
        composerName: 'inbox',
        placeholder: 'Follow up in chat…',
        text: model.followUpText,
        mention: model.followUpMention,
        files: model.followUpFiles,
        sending: model.followUpSending,
        typing: false,
        error: model.followUpError,
        replyTo: null,
        focusSeq: model.followUpFocusSeq,
        scrolledUp: false,
        onInput: value => InboxMessage.UpdatedFollowUp({ value }),
        onFilesChosen: picked => InboxMessage.AddedFollowUpFiles({ files: picked }),
        onRemoveFile: index => InboxMessage.RemovedFollowUpFile({ index }),
        onMention: mention => InboxMessage.MentioningInFollowUp({ mention }),
        onMentioned: file => InboxMessage.MentionedInFollowUp({ file }),
        onCancelReply: InboxMessage.IgnoredComposer(),
        onSubmit: InboxMessage.SubmittedFollowUp(),
        onComposerEvent: mapComposerEvent,
      }),
    )
}

function mapDropEvent(event: DropZoneEvent) {
  return event._tag === 'Dragging'
    ? InboxMessage.DraggingOverFollowUp({ active: event.active })
    : InboxMessage.AddedFollowUpFiles({ files: event.files })
}

function mapComposerEvent(event: ComposerInputEvent) {
  switch (event._tag) {
    case 'Submitted':
      return InboxMessage.SubmittedFollowUp()
    case 'CancelledReply':
      return InboxMessage.IgnoredComposer()
    case 'Mentioning':
      return InboxMessage.MentioningInFollowUp({ mention: event.mention })
    case 'PastedFiles':
      return InboxMessage.AddedFollowUpFiles({ files: event.files })
  }
}
