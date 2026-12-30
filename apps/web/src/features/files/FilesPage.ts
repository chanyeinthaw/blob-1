import { Api, type ApiError } from '@blob-1/client/api'
import {
  type FileDetail,
  type FilesPage as FilesPagePayload,
  type FileUse,
  StoredFile,
} from '@blob-1/contracts'
import { Effect, Queue, Schema, Stream } from 'effect'
import { HttpClient } from 'effect/http'
import { AsyncResult } from 'effect/reactivity'
import { Command, Mount, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Dialog } from 'effect/ui/kit'

import { LineIcon } from '~/components/Icon'
import {
  DownloadIcon,
  FolderIcon,
  GlobeIcon,
  InboxIcon,
  ListChecksIcon,
  MessageSquareIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  UploadIcon,
} from '~/components/icons'
import { PhoneBackButton, PhoneHeader, phoneButtonClass } from '~/components/layout/Phone'
import {
  EmptyState,
  FieldError,
  focusRingClassName,
  Framed,
  PageError,
  TitleStrip,
} from '~/components/layout/Page'
import { LinesSkeleton, ListSkeleton } from '~/components/layout/Skeleton'
import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
import { TipButton } from '~/components/ui/TipButton'
import {
  buttonClass,
  dialogBackdropClass,
  dialogFooterClass,
  dialogPopupClass,
  dialogTitleClass,
  dialogViewportClass,
  inputClass,
  toggleGroupClass,
  toggleItemClass,
} from '~/components/ui/styles'
import { AttachDropZone, type DropZoneEvent } from '~/features/webchat/chatMounts'
import {
  FileQuery,
  FilesQuery,
  InvalidateQueries,
  queryErrorMessage,
  queryValue,
} from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'
import { AppNavigation, AppRoute } from '~/routes'

import { Attached, Mention, mentionFile, mergeFiles, uploadedTo } from '~/features/webchat/attached'
import { ChatComposerView, floatingComposerPaddingClass } from '~/features/webchat/ChatParts'
import { SendEvent, SendMessage } from '~/features/webchat/sendMessage'

import { downloadUrl, fileIcon, fileTint, formatBytes, isImageFile, previewUrl } from './fileLook'
import { FilePreview } from './FilePreview'
import { uploadFile } from './upload'

const PAGE_SIZE = 60

const FilesFilter = Schema.Literals(['all', 'you', 'agent', 'public'])
type FilesFilter = typeof FilesFilter.Type

/** What shows of a file: itself, or what the agent knows about it. */
const FileTab = Schema.Literals(['preview', 'about'])
type FileTab = typeof FileTab.Type

const FILTERS: ReadonlyArray<{ readonly id: FilesFilter; readonly label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'you', label: 'You' },
  { id: 'agent', label: 'Agent' },
  { id: 'public', label: 'Public' },
]

/** One file on its way to the server. */
const Upload = Schema.Struct({ name: Schema.String, percent: Schema.Int })

const UploadEvent = UiSchema.TaggedEnum({
  Moved: { upload: Upload },
  Finished: { id: Schema.NullOr(Schema.String), error: Schema.NullOr(Schema.String) },
})
type UploadEvent = typeof UploadEvent.Type

/** `forget` also deletes what is known of the file. */
const FileAction = Schema.Literals(['publish', 'unpublish', 'delete', 'forget'])

const FilesMessage = UiSchema.TaggedEnum({
  RefreshRequested: {},
  Typed: { value: Schema.String },
  ChangedFilter: { filter: FilesFilter },
  ClickedMore: {},
  SetDragging: { active: Schema.Boolean },
  ChoseFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  Uploading: { event: UploadEvent },
  SelectedChanged: {},
  Changed: { action: FileAction },
  Renaming: { name: Schema.NullOr(Schema.String) },
  Renamed: {},
  ChangeDone: { error: Schema.NullOr(Schema.String), deleted: Schema.Boolean },
  CopiedLink: { url: Schema.String },
  ClickedDescribe: {},
  Described: { error: Schema.NullOr(Schema.String) },
  ChangedTab: { tab: FileTab },
  TypedQuestion: { value: Schema.String },
  AttachedFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  RemovedFile: { index: Schema.Int },
  Mentioning: { mention: Schema.NullOr(Mention) },
  Mentioned: { file: StoredFile },
  Ignored: {},
  Asked: {},
  Asking: { event: SendEvent },
})

export class UploadFiles extends Command.Service<UploadFiles>()('files/Upload', {
  args: { files: Schema.Array(Schema.instanceOf(File)) },
  success: UploadEvent,
  stream: true,
  invalidates: () => [FilesQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient
      return ({ files }) =>
        Stream.callback<UploadEvent>(
          Effect.fnUntraced(
            function* (queue) {
              let id: string | null = null
              for (const file of files) {
                const { name, size } = file
                yield* Queue.offer(queue, UploadEvent.Moved({ upload: { name, percent: 0 } }))
                const done = yield* uploadFile(file, at =>
                  Queue.offer(
                    queue,
                    UploadEvent.Moved({
                      upload: { name, percent: Math.floor((at / Math.max(1, size)) * 100) },
                    }),
                  ).pipe(Effect.asVoid),
                )
                id = done.id
              }
              yield* Queue.offer(queue, UploadEvent.Finished({ id, error: null }))
            },
            (upload, queue) =>
              upload.pipe(
                Effect.provideService(HttpClient.HttpClient, http),
                Effect.catch(err =>
                  Queue.offer(
                    queue,
                    UploadEvent.Finished({ id: null, error: formatApiError(err) }),
                  ),
                ),
                Effect.andThen(Queue.end(queue)),
              ),
          ),
        )
    }),
  )
}

export class ChangeFile extends Command.Service<ChangeFile>()('files/Change', {
  args: { id: Schema.String, action: FileAction },
  success: FilesMessage,
  invalidates: () => [FilesQuery, FileQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id, action }) => {
        const deletes = action === 'delete' || action === 'forget'
        const change = deletes
          ? api.request('files.delete', { id, keepDetails: action === 'delete' })
          : Effect.asVoid(api.request(`files.${action}`, { id }))
        return change.pipe(
          Effect.match({
            onSuccess: () => FilesMessage.ChangeDone({ error: null, deleted: action === 'forget' }),
            onFailure: err =>
              FilesMessage.ChangeDone({ error: formatApiError(err), deleted: false }),
          }),
        )
      }
    }),
  )
}

export class RenameFile extends Command.Service<RenameFile>()('files/Rename', {
  args: { id: Schema.String, name: Schema.String },
  success: FilesMessage,
  invalidates: () => [FilesQuery, FileQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id, name }) =>
        api.request('files.rename', { id, name }).pipe(
          Effect.match({
            onSuccess: () => FilesMessage.ChangeDone({ error: null, deleted: false }),
            onFailure: err =>
              FilesMessage.ChangeDone({ error: formatApiError(err), deleted: false }),
          }),
        )
    }),
  )
}

export class DescribeFile extends Command.Service<DescribeFile>()('files/Describe', {
  args: { id: Schema.String },
  success: FilesMessage,
  invalidates: () => [FilesQuery, FileQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id }) =>
        api.request('files.describe', { id }).pipe(
          Effect.match({
            onSuccess: () => FilesMessage.Described({ error: null }),
            onFailure: err => FilesMessage.Described({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class CopyFileLink extends Command.Service<CopyFileLink>()('files/CopyLink', {
  args: { url: Schema.String },
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ url }) =>
      Effect.tryPromise(() => navigator.clipboard.writeText(url)).pipe(Effect.ignore),
    ),
  )
}

type H = Html.H<typeof FilesMessage.Type>

/** `Today`, `Yesterday` or the date. */
function dayLabel(ts: number): string {
  const date = new Date(ts * 1000)
  const now = new Date()
  if (date.toDateString() === now.toDateString()) return 'Today'
  now.setDate(now.getDate() - 1)
  if (date.toDateString() === now.toDateString()) return 'Yesterday'
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  })
}

/** `File removed today`, or with the date. */
function removedLabel(ts: number): string {
  const day = dayLabel(ts)
  return `File removed ${day === 'Today' || day === 'Yesterday' ? day.toLowerCase() : day}`
}

const sourceLabel = (file: StoredFile) => (file.source === 'agent' ? 'Agent' : 'You')

function thumbnail(h: H, file: StoredFile) {
  const box =
    'size-11 shrink-0 rounded-[12px] max-md:border max-md:border-black/[0.08] max-md:bg-card md:size-7 md:rounded-[7px]'
  return isImageFile(file) && file.deletedAt === null
    ? h.img
        .attrs({ src: previewUrl(file.id), alt: '', loading: 'lazy', draggable: 'false' })
        .class(cn(box, 'border border-border object-cover'))
    : h.span
        .class(
          cn(
            box,
            'grid place-items-center',
            file.deletedAt === null
              ? fileTint(file.name)
              : 'bg-muted text-muted-foreground grayscale',
          ),
        )
        .children(fileIcon(h, file.name, 'size-5 md:size-4'))
}

function listRow(h: H, file: StoredFile, active: boolean) {
  return h.a
    .key(file.id)
    .attrs({
      href: AppRoute.File.href({ params: { id: file.id } }),
      'aria-current': active ? 'page' : undefined,
    })
    .class(
      cn(
        'flex h-[70px] w-full items-center gap-3.5 rounded-[8px] px-2 hover:bg-accent md:h-11 md:gap-2.5',
        active && 'md:bg-accent',
        focusRingClassName,
      ),
    )
    .children(
      thumbnail(h, file),
      h.span
        .class('flex min-w-0 flex-1 flex-col')
        .children(
          h.span.class('truncate text-[17px] md:text-[13px] md:font-medium').children(file.name),
          h.span
            .class(
              'flex min-w-0 items-center gap-1.5 text-[14px] text-muted-foreground md:text-[11px]',
            )
            .children(
              file.deletedAt === null
                ? `${sourceLabel(file)} · ${formatBytes(file.size)}`
                : sourceLabel(file),
              file.deletedAt === null
                ? null
                : h.span
                    .class(
                      'shrink-0 rounded-[5px] border border-border bg-secondary px-1.5 text-[12px] md:text-[10.5px]',
                    )
                    .children('File removed'),
            ),
        ),
      file.isPublic
        ? GlobeIcon(h, { className: 'size-3.5 shrink-0 text-muted-foreground', strokeWidth: 1.75 })
        : null,
    )
}

function searchField(h: H, value: string) {
  return h.label
    .class(
      'flex h-12 items-center gap-2.5 rounded-full border border-black/[0.09] bg-card px-4 shadow-[0_4px_16px_rgba(0,0,0,0.05)] md:h-7 md:gap-2 md:rounded-[7px] md:border-0 md:bg-secondary md:px-2 md:shadow-none',
    )
    .children(
      LineIcon(h, 'search', 'size-[22px] md:size-3.5 md:text-muted-foreground'),
      h.input
        .attrs({ type: 'search', 'aria-label': 'Search files', placeholder: 'Search' })
        .value(value)
        .class(
          'h-full min-w-0 flex-1 bg-transparent text-[17px] outline-none md:text-[13px] [&::-webkit-search-cancel-button]:hidden',
        )
        .on('input', event => FilesMessage.Typed({ value: event.value })),
    )
}

function filterTabs(h: H, filter: FilesFilter) {
  return h.div
    .attrs({ role: 'tablist', 'aria-label': 'Files' })
    .class('flex gap-0.5 md:grid md:grid-cols-4 md:rounded-[7px] md:bg-secondary md:p-0.5')
    .children(
      FILTERS.map(({ id, label }) =>
        h.button
          .key(id)
          .attrs({ type: 'button', role: 'tab', 'aria-selected': id === filter ? 'true' : 'false' })
          .class(
            cn(
              'h-11 rounded-full px-4 text-[17px] font-medium md:h-6 md:rounded-[5px] md:px-0 md:text-xs',
              id === filter
                ? 'bg-[#ededf0] text-foreground md:bg-card md:shadow-[var(--shadow-card)]'
                : 'text-muted-foreground hover:text-foreground',
              focusRingClassName,
            ),
          )
          .on('click', FilesMessage.ChangedFilter({ filter: id }))
          .children(label),
      ),
    )
}

/** Messages name their pictures by the start of the id. */
const isNamed = (file: StoredFile, id: string | null) =>
  id !== null && file.id.startsWith(id.slice(0, id.indexOf('.')))

function groupedRows(h: H, files: ReadonlyArray<StoredFile>, shownId: string | null) {
  return files.flatMap((file, i) => {
    const day = dayLabel(file.createdAt)
    const previous = files[i - 1]
    const row = listRow(h, file, isNamed(file, shownId))
    return previous !== undefined && dayLabel(previous.createdAt) === day
      ? [row]
      : [
          h.p
            .key(`day-${day}`)
            .class('px-2 pt-3 pb-1 text-[12px] font-medium text-muted-foreground md:text-[11px]')
            .children(day),
          row,
        ]
  })
}

function uploadButton(h: H, disabled: boolean, onPhone = false) {
  return h.label
    .attrs({ 'aria-label': 'Upload' })
    .class(
      cn(
        onPhone ? phoneButtonClass : buttonClass({ size: 'sm' }),
        'cursor-pointer focus-within:ring-2 focus-within:ring-ring/60 focus-within:ring-inset',
        disabled && 'pointer-events-none opacity-50',
      ),
    )
    .children(
      onPhone
        ? PlusIcon(h, { className: 'size-[22px]', strokeWidth: 2 })
        : UploadIcon(h, { className: 'size-3.5' }),
      onPhone ? null : 'Upload',
      h.input
        .attrs({ type: 'file', multiple: '' })
        .disabled(disabled)
        .class('sr-only')
        .value('')
        .on('change', ({ files }) => FilesMessage.ChoseFiles({ files })),
    )
}

const uploadLabel = (upload: typeof Upload.Type | null) =>
  upload === null ? '' : `${upload.name} · ${upload.percent}%`

function usePlace(use: FileUse) {
  if (use.kind === 'inbox') {
    return { icon: InboxIcon, href: AppRoute.InboxItem.href({ params: { id: use.ref } }) }
  }
  if (use.kind === 'task') return { icon: ListChecksIcon, href: undefined }
  return {
    icon: MessageSquareIcon,
    href:
      use.threadId === null
        ? AppRoute.Chat.href({ search: { message: use.ref } })
        : AppRoute.Thread.href({ params: { threadId: String(use.threadId) } }),
  }
}

function usedIn(h: H, uses: ReadonlyArray<FileUse>) {
  return section(
    h,
    'Used in',
    h.ul.class('-mx-2 flex flex-col').children(
      uses.map(use => {
        const { icon, href } = usePlace(use)
        const content = [
          icon(h, { className: 'size-3.5 shrink-0 text-muted-foreground', strokeWidth: 1.75 }),
          h.span
            .class('min-w-0 flex-1 truncate')
            .children(
              use.title.replace(/\s+/g, ' ').trim() || (use.kind === 'task' ? 'Task' : 'Chat'),
            ),
          h.span
            .class('shrink-0 text-xs text-muted-foreground tabular-nums')
            .children(dayLabel(use.at)),
        ]
        const cls =
          'flex h-11 items-center gap-2.5 rounded-[7px] px-2 text-[15px] md:h-8 md:text-[13px]'
        return h.li.key(`${use.kind}-${use.ref}`).children(
          href === undefined
            ? h.div.class(cls).children(content)
            : h.a
                .attrs({ href })
                .class(cn(cls, 'hover:bg-accent', focusRingClassName))
                .children(content),
        )
      }),
    ),
  )
}

function section(h: H, title: string, body: View.Content<typeof FilesMessage.Type>) {
  return h.section
    .class('flex flex-col gap-1.5')
    .children(
      h.h3.class('text-[13px] font-medium text-muted-foreground md:text-xs').children(title),
      body,
    )
}

const FILE_TABS = [
  ['preview', 'Preview'],
  ['about', 'About'],
] as const

/** Whether nothing is known of the file, so that there is nothing to keep without it. */
const isUnknown = ({ file, facts, hasText }: FileDetail) =>
  file.about === '' && facts.length === 0 && !hasText

function forgetButton(h: H, file: StoredFile, busy: boolean) {
  return ConfirmDialog(h, {
    key: `forget-${file.id}`,
    props: {
      title: `Delete everything about ${file.name}?`,
      detail: 'What the agent knows about it is deleted, too.',
      confirmLabel: 'Delete everything',
      triggerLabel: 'Delete everything',
      triggerVariant: 'outline',
      triggerSize: 'sm',
      disabled: busy,
    },
    onEmit: { Confirmed: () => FilesMessage.Changed({ action: 'forget' }) },
  })
}

function fileActions(
  h: H,
  detail: FileDetail,
  model: { readonly tab: FileTab; readonly busy: boolean },
) {
  const { file, url } = detail
  if (file.deletedAt !== null) return forgetButton(h, file, model.busy)
  return h.div.class('flex shrink-0 items-center gap-0.5').children(
    h.div
      .attrs({ role: 'group', 'aria-label': 'View' })
      .class(cn(toggleGroupClass, 'mr-1.5'))
      .children(
        FILE_TABS.map(([id, label]) =>
          h.button
            .key(id)
            .attrs({ type: 'button', 'aria-pressed': model.tab === id ? 'true' : 'false' })
            .class(cn(toggleItemClass, focusRingClassName))
            .on('click', FilesMessage.ChangedTab({ tab: id }))
            .children(label),
        ),
      ),
    h.a
      .attrs({
        href: downloadUrl(file.id),
        download: file.name,
        'aria-label': `Download ${file.name}`,
      })
      .class(actionClass)
      .children(DownloadIcon(h, { className: 'size-4 md:size-3.5', strokeWidth: 1.75 })),
    h.button
      .attrs({ type: 'button', 'aria-label': `Rename ${file.name}` })
      .disabled(model.busy)
      .class(actionClass)
      .on('click', FilesMessage.Renaming({ name: file.name }))
      .children(PencilIcon(h, { className: 'size-4 md:size-3.5', strokeWidth: 1.75 })),
    url === null
      ? ConfirmDialog(h, {
          key: `publish-${file.id}`,
          props: {
            title: `Make a public link to ${file.name}?`,
            detail: 'Anyone who has the link can open the file.',
            confirmLabel: 'Make link',
            confirmVariant: 'default',
            triggerAriaLabel: 'Public link',
            triggerVariant: 'ghost',
            triggerSize: 'icon',
            triggerClassName: actionClass,
            icon: 'link-2',
            iconClassName: 'size-4 md:size-3.5',
            tooltip: 'Public link',
            disabled: model.busy,
          },
          onEmit: { Confirmed: () => FilesMessage.Changed({ action: 'publish' }) },
        })
      : null,
    ConfirmDialog(h, {
      key: `delete-${file.id}`,
      props: {
        title: `Delete ${file.name}?`,
        detail: isUnknown(detail)
          ? 'Its backup copy is deleted, too.'
          : 'You can remove only the file and keep what the agent knows about it. Its backup copy goes either way.',
        confirmLabel: isUnknown(detail) ? 'Delete' : 'Remove file',
        otherLabel: isUnknown(detail) ? undefined : 'Delete everything',
        triggerAriaLabel: `Delete ${file.name}`,
        triggerVariant: 'ghost',
        triggerSize: 'icon',
        triggerClassName: actionClass,
        icon: 'trash-2',
        iconClassName: 'size-4 md:size-3.5',
        tooltip: 'Delete',
        disabled: model.busy,
      },
      onEmit: {
        Confirmed: ({ other }) =>
          FilesMessage.Changed({ action: other || isUnknown(detail) ? 'forget' : 'delete' }),
      },
    }),
  )
}

const actionClass = buttonClass({
  variant: 'ghost',
  size: 'icon',
  className: 'size-10 text-muted-foreground md:size-7',
})

function publicLink(h: H, url: string, busy: boolean) {
  return section(
    h,
    'Public link',
    h.div.class('flex items-center gap-1').children(
      h.a
        .attrs({ href: url, target: '_blank', rel: 'noreferrer' })
        .class('min-w-0 flex-1 truncate text-[15px] text-primary hover:underline md:text-[13px]')
        .children(url),
      TipButton(h, {
        key: `copy-${url}`,
        props: { tip: 'Copy link', ariaLabel: 'Copy link', icon: 'copy', size: 'icon-xs' },
        onEmit: { Clicked: () => FilesMessage.CopiedLink({ url }) },
      }),
      TipButton(h, {
        key: `stop-${url}`,
        props: {
          tip: 'Remove link',
          ariaLabel: 'Remove link',
          icon: 'x',
          size: 'icon-xs',
          disabled: busy,
        },
        onEmit: { Clicked: () => FilesMessage.Changed({ action: 'unpublish' }) },
      }),
    ),
  )
}

interface DetailModel {
  readonly tab: FileTab
  readonly question: string
  readonly attached: ReadonlyArray<Attached>
  readonly mention: Mention | null
  readonly focusSeq: number
  readonly asking: boolean
  readonly askError: string | null
  readonly busy: boolean
  /** The name being typed for the file. */
  readonly renaming: string | null
  /** The id of the file being described once more. */
  readonly describing: string | null
}

function composer(h: H, model: DetailModel) {
  return ChatComposerView(h, {
    composerName: 'file',
    placeholder: 'Ask about this file…',
    text: model.question,
    files: model.attached,
    mention: model.mention,
    sending: model.asking,
    typing: false,
    error: model.askError,
    replyTo: null,
    focusSeq: model.focusSeq,
    onInput: value => FilesMessage.TypedQuestion({ value }),
    onFilesChosen: files => FilesMessage.AttachedFiles({ files }),
    onRemoveFile: index => FilesMessage.RemovedFile({ index }),
    onMention: mention => FilesMessage.Mentioning({ mention }),
    onMentioned: file => FilesMessage.Mentioned({ file }),
    onCancelReply: FilesMessage.Ignored(),
    onSubmit: FilesMessage.Asked(),
    onComposerEvent: event => {
      switch (event._tag) {
        case 'Submitted':
          return FilesMessage.Asked()
        case 'CancelledReply':
          return FilesMessage.Ignored()
        case 'Mentioning':
          return FilesMessage.Mentioning({ mention: event.mention })
        case 'PastedFiles':
          return FilesMessage.AttachedFiles({ files: event.files })
      }
    },
  })
}

function describeButton(h: H, file: StoredFile, describing: string | null) {
  const label = file.about === '' ? 'Describe' : 'Regenerate'
  return h.button
    .attrs({ type: 'button' })
    .disabled(describing !== null)
    .class(buttonClass({ variant: 'outline', size: 'sm', className: 'self-start' }))
    .on('click', FilesMessage.ClickedDescribe())
    .children(
      RefreshCwIcon(h, { className: 'size-3.5' }),
      describing === file.id ? 'Reading…' : label,
    )
}

/** What the agent knows about a file. */
function about(h: H, detail: FileDetail, model: DetailModel) {
  const { file, facts, uses, url } = detail
  return h.div
    .class('min-h-0 flex-1 overflow-y-auto overscroll-contain')
    .children(
      h.div
        .class(
          cn(
            'flex flex-col gap-6 px-4 pt-5 md:px-5',
            file.deletedAt === null
              ? floatingComposerPaddingClass(false, model.attached.length > 0)
              : 'pb-6',
          ),
        )
        .children(
          file.about === ''
            ? null
            : h.p
                .class('max-w-[640px] text-[16px] leading-[1.55] break-words md:text-[14px]')
                .children(file.about),
          facts.length === 0
            ? null
            : h.dl
                .class(
                  'grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-2 text-[15px] md:text-[13px]',
                )
                .children(
                  facts.flatMap(([name = '', value = ''], i) => [
                    h.dt.key(`name-${i}`).class('text-muted-foreground').children(name),
                    h.dd.key(`value-${i}`).class('break-words').children(value),
                  ]),
                ),
          file.original === null
            ? null
            : h.p
                .class('text-[15px] break-words text-muted-foreground md:text-[13px]')
                .children(`Uploaded as ${file.original}`),
          file.deletedAt === null ? describeButton(h, file, model.describing) : null,
          url === null ? null : publicLink(h, url, model.busy),
          uses.length === 0 ? null : usedIn(h, uses),
        ),
    )
}

/** The file, or what the agent knows about it, under the composer that asks about it. */
function fileDetail(h: H, detail: FileDetail, model: DetailModel) {
  const { file } = detail
  const meta = [
    formatBytes(file.size),
    sourceLabel(file),
    dayLabel(file.createdAt),
    ...(file.isCopied ? ['Backed up'] : []),
    ...(file.deletedAt === null ? [] : [removedLabel(file.deletedAt)]),
  ]
  return h.div.class('relative flex min-h-0 flex-1 flex-col').children(
    h.div
      .class(
        'flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border/70 px-4 py-2 md:h-[54px] md:flex-nowrap md:py-0 md:pr-3 md:pl-5',
      )
      .children(
        h.div
          .class('min-w-0 flex-1 max-md:basis-full')
          .children(
            h.h2.class('truncate text-[16px] font-semibold md:text-[13.5px]').children(file.name),
            h.p
              .class('truncate text-xs text-muted-foreground md:text-[11.5px]')
              .children(meta.join(' · ')),
          ),
        fileActions(h, detail, model),
      ),
    model.tab === 'about' || file.deletedAt !== null
      ? about(h, detail, model)
      : FilePreview(h, {
          key: file.id,
          props: { id: file.id, name: file.name, size: file.size, hasRoom: true },
        }),
    file.deletedAt === null ? composer(h, model) : null,
    renameDialog(h, model),
  )
}

function renameDialog(h: H, model: DetailModel) {
  return Dialog(h, {
    props: { open: model.renaming !== null },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => FilesMessage.Renaming({ name: null }),
      Settled: () => undefined,
    },
    view: dialog =>
      dialog.portal(h.div)?.children(
        dialog.backdrop(h.div)?.class(dialogBackdropClass) ?? null,
        dialog
          .viewport(h.div)
          .class(dialogViewportClass)
          .children(
            dialog
              .popup(h.div)
              .class(dialogPopupClass)
              .children(
                dialog.title(h.h2).class(dialogTitleClass).children('Rename file'),
                h.form
                  .class('contents')
                  .on('submit', FilesMessage.Renamed())
                  .children(
                    h.input
                      .attrs({ 'aria-label': 'Name', maxlength: '180' })
                      .value(model.renaming ?? '')
                      .class(inputClass())
                      .on('input', ({ value }) => FilesMessage.Renaming({ name: value })),
                    h.div.class(dialogFooterClass).children(
                      h.button
                        .attrs({ type: 'button' })
                        .class(buttonClass({ variant: 'outline' }))
                        .on('click', FilesMessage.Renaming({ name: null }))
                        .children('Cancel'),
                      h.button
                        .attrs({ type: 'submit' })
                        .disabled((model.renaming ?? '').trim() === '')
                        .class(buttonClass())
                        .children('Rename'),
                    ),
                  ),
              ),
          ),
      ) ?? h.text(''),
  })
}

/** Whether there are no files at all. */
const isBlank = (
  page: FilesPagePayload | undefined,
  narrowed: { readonly words: string; readonly filter: FilesFilter },
) => page?.files.length === 0 && narrowed.words.trim() === '' && narrowed.filter === 'all'

/** The files under the search, or why there are none. */
function fileList(
  h: H,
  result: AsyncResult.AsyncResult<FilesPagePayload, ApiError>,
  narrowed: { readonly words: string; readonly filter: FilesFilter },
  shownId: string | null,
  uploading: boolean,
) {
  const page = queryValue(result)
  if (page === undefined) {
    return AsyncResult.isFailure(result)
      ? PageError(
          h,
          queryErrorMessage(result, 'Failed to load files'),
          FilesMessage.RefreshRequested(),
        )
      : ListSkeleton(h)
  }
  if (page.files.length === 0) {
    if (isBlank(page, narrowed)) {
      return EmptyState(h, {
        icon: FolderIcon,
        text: 'No files yet',
        action: uploadButton(h, uploading),
      })
    }
    return h.p
      .class('px-2 py-6 text-center text-[15px] text-muted-foreground md:text-[13px]')
      .children(
        narrowed.words === '' && narrowed.filter === 'public'
          ? 'No public files'
          : 'No files found',
      )
  }
  return h.div.class('flex flex-col').children(
    ...groupedRows(h, page.files, shownId),
    page.hasMore
      ? h.button
          .key('more')
          .attrs({ type: 'button' })
          .class(buttonClass({ variant: 'ghost', size: 'sm', className: 'mt-2 self-center' }))
          .on('click', FilesMessage.ClickedMore())
          .children('Show more')
      : null,
  )
}

function details(
  h: H,
  result: AsyncResult.AsyncResult<FileDetail, ApiError>,
  model: DetailModel,
  shownId: string | null,
) {
  const detail = queryValue(result)
  if (detail !== undefined && isNamed(detail.file, shownId)) return fileDetail(h, detail, model)
  if (AsyncResult.isFailure(result)) {
    return EmptyState(h, {
      icon: FolderIcon,
      text: queryErrorMessage(result, 'This file is gone'),
    })
  }
  return shownId === null ? null : h.div.class('p-5').children(LinesSkeleton(h))
}

/** The list, and beside it what is known about one file. A phone shows one of the two. */
function split(
  h: H,
  queries: {
    readonly files: AsyncResult.AsyncResult<FilesPagePayload, ApiError>
    readonly detail: AsyncResult.AsyncResult<FileDetail, ApiError>
  },
  model: DetailModel & {
    readonly words: string
    readonly filter: FilesFilter
    readonly upload: typeof Upload.Type | null
  },
  selected: string | null,
) {
  const shownId = selected ?? queryValue(queries.files)?.files[0]?.id ?? null
  return h.div.class('flex min-h-0 min-w-0 flex-1').children(
    h.div
      .class(
        cn(
          'w-full min-w-0 flex-col md:flex md:w-[290px] md:shrink-0 md:border-r md:border-border/70',
          selected === null ? 'flex' : 'hidden',
        ),
      )
      .children(
        // On a phone the search field is at the end, over the tabs.
        h.div
          .class('contents md:flex md:shrink-0 md:flex-col md:gap-2 md:px-2.5 md:pt-2.5 md:pb-1')
          .children(
            h.div
              .class('order-last px-4 pt-1 pb-2 md:order-none md:p-0')
              .children(searchField(h, model.words)),
            h.div.class('px-3.5 pb-2 md:p-0').children(filterTabs(h, model.filter)),
          ),
        h.div
          .class('min-h-0 flex-1 overflow-y-auto px-2 pb-4')
          .children(fileList(h, queries.files, model, shownId, model.upload !== null)),
      ),
    h.div
      .class(cn('min-w-0 flex-1 flex-col md:flex', selected === null ? 'hidden' : 'flex'))
      .children(details(h, queries.detail, model, shownId)),
  )
}

function phoneHeader(h: H, upload: typeof Upload.Type | null, selected: string | null) {
  return PhoneHeader(h, {
    left:
      selected === null
        ? PhoneBackButton(h, AppRoute.More.href(), 'Back to More')
        : PhoneBackButton(h, AppRoute.Files.href(), 'All files'),
    middle: h.h1.children(uploadLabel(upload) || 'Files'),
    right: h.div.children(selected === null ? uploadButton(h, upload !== null, true) : null),
  })
}

function mapDrop(event: DropZoneEvent) {
  return event._tag === 'Dragging'
    ? FilesMessage.SetDragging({ active: event.active })
    : FilesMessage.ChoseFiles({ files: event.files })
}

/** Every file the owner sent and the agent made, and beside them what the agent knows about one. */
export const FilesPage = Html.component({
  name: 'FilesPage',
  /** The file the address names. A phone shows the list without one. */
  props: Schema.Struct({ selected: Schema.NullOr(Schema.String) }),
  model: Schema.Struct({
    words: Schema.String,
    filter: FilesFilter,
    limit: Schema.Int,
    dragging: Schema.Boolean,
    upload: Schema.NullOr(Upload),
    tab: FileTab,
    question: Schema.String,
    attached: Schema.Array(Attached),
    mention: Schema.NullOr(Mention),
    focusSeq: Schema.Int,
    asking: Schema.Boolean,
    askError: Schema.NullOr(Schema.String),
    busy: Schema.Boolean,
    renaming: Schema.NullOr(Schema.String),
    describing: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
  }),
  message: FilesMessage,
  queries: {
    files: {
      query: FilesQuery,
      args: ({ model: { words, filter, limit } }) => ({
        words: words.trim(),
        source: filter === 'you' || filter === 'agent' ? filter : undefined,
        isPublic: filter === 'public',
        withRemoved: true,
        limit,
      }),
      debounce: '150 millis',
    },
    detail: {
      query: FileQuery,
      args: ({ props, queries }) => {
        const id = props.selected ?? queryValue(queries.files)?.files[0]?.id
        return id === undefined ? undefined : { id }
      },
    },
  },
}).make({
  init: () => ({
    words: '',
    filter: 'all' as const,
    limit: PAGE_SIZE,
    dragging: false,
    upload: null,
    tab: 'preview' as const,
    question: '',
    attached: [],
    mention: null,
    focusSeq: 0,
    asking: false,
    askError: null,
    busy: false,
    renaming: null,
    describing: null,
    error: null,
  }),
  onPropsChange: (next, prev) =>
    next.selected === prev.selected ? undefined : FilesMessage.SelectedChanged(),
  update: {
    RefreshRequested: $ => $.run(InvalidateQueries.make({ keys: ['files'] }).pipe(Command.asNoop)),
    Typed: ($, { value }) => $.evolve({ words: value, limit: PAGE_SIZE }),
    ChangedFilter: ($, { filter }) => $.evolve({ filter, limit: PAGE_SIZE }),
    ClickedMore: $ => $.evolve({ limit: limit => limit + PAGE_SIZE }),
    SetDragging: ($, { active }) => $.evolve({ dragging: active }),
    ChoseFiles: ($, { files }) =>
      files.length === 0 || $.model.upload !== null
        ? $.model
        : $.evolve({ error: null }).run(
            UploadFiles.make({ files }).pipe(
              Command.map(event => FilesMessage.Uploading({ event })),
            ),
          ),
    Uploading: ($, { event }) => {
      if (event._tag === 'Moved') return $.evolve({ upload: event.upload })
      const next = $.evolve({ upload: null, error: event.error })
      return event.id === null
        ? next
        : next.run(AppNavigation.File.push({ params: { id: event.id } }).pipe(Command.asNoop))
    },
    SelectedChanged: $ =>
      $.evolve({
        question: '',
        attached: [],
        mention: null,
        askError: null,
        renaming: null,
        error: null,
      }),
    Changed: ($, { action }) => {
      const id = queryValue($.queries.detail)?.file.id
      if (id === undefined || $.model.busy) return $.model
      return $.evolve({
        busy: true,
        error: null,
        // Where the link shows.
        tab: tab => (action === 'publish' ? 'about' : tab),
      }).run(ChangeFile.make({ id, action }))
    },
    Renaming: ($, { name }) => $.evolve({ renaming: name }),
    Renamed: $ => {
      const file = queryValue($.queries.detail)?.file
      const name = $.model.renaming?.trim() ?? ''
      if (file === undefined || $.model.busy || name === '') return $.model
      if (name === file.name) return $.evolve({ renaming: null })
      return $.evolve({ busy: true, renaming: null, error: null }).run(
        RenameFile.make({ id: file.id, name }),
      )
    },
    ChangeDone: ($, { error, deleted }) => {
      const next = $.evolve({ busy: false, error })
      return deleted ? next.run(AppNavigation.Files.replace().pipe(Command.asNoop)) : next
    },
    ClickedDescribe: $ => {
      const id = queryValue($.queries.detail)?.file.id
      if (id === undefined || $.model.describing !== null) return $.model
      return $.evolve({ describing: id, error: null }).run(DescribeFile.make({ id }))
    },
    Described: ($, { error }) => $.evolve({ describing: null, error }),
    CopiedLink: ($, { url }) => $.run(CopyFileLink.make({ url }).pipe(Command.asNoop)),
    ChangedTab: ($, { tab }) => $.evolve({ tab }),
    TypedQuestion: ($, { value }) => $.evolve({ question: value, askError: null }),
    AttachedFiles: ($, { files }) => $.evolve({ attached: list => mergeFiles(list, files) }),
    RemovedFile: ($, { index }) =>
      $.evolve({ attached: list => list.filter((_, i) => i !== index) }),
    Mentioning: ($, { mention }) => $.evolve({ mention }),
    Mentioned: ($, { file }) => {
      const { question, attached, mention } = $.model
      const next = mentionFile({ text: question, files: attached, mention }, file)
      return $.evolve({
        question: next.text,
        attached: next.files,
        mention: null,
        focusSeq: n => n + 1,
      })
    },
    Ignored: $ => $.model,
    Asked: $ => {
      const file = queryValue($.queries.detail)?.file
      const { question, attached, asking } = $.model
      const text = question.trim()
      if (file === undefined || asking || (text === '' && attached.length === 0)) return $.model
      const { id, name, size } = file
      return $.evolve({ asking: true, askError: null }).run(
        SendMessage.make({
          text,
          files: [{ key: id, id, name, size, file: null, at: size }, ...attached],
        }).pipe(Command.map(event => FilesMessage.Asking({ event }))),
      )
    },
    Asking: ($, { event }) => {
      if (event._tag === 'Uploaded') {
        return $.evolve({ attached: list => uploadedTo(list, event.key, event.at) })
      }
      if (event._tag === 'Failed') return $.evolve({ asking: false, askError: event.error })
      return $.evolve({ asking: false, question: '', attached: [] }).run(
        AppNavigation.Chat.push().pipe(Command.asNoop),
      )
    },
  },
  view: (h, model) => {
    const page = queryValue(h.queries.files)
    const isEmpty = isBlank(page, model)
    const { selected } = h.props

    const body = split(h, h.queries, model, selected)

    return Framed(
      h,
      h.div
        .class('shrink-0')
        .children(
          phoneHeader(h, model.upload, selected),
          TitleStrip(
            h,
            'Files',
            [
              h.span
                .class('min-w-0 truncate text-xs text-muted-foreground tabular-nums')
                .children(uploadLabel(model.upload)),
              ...(isEmpty ? [] : [uploadButton(h, model.upload !== null)]),
            ],
            { mobile: false },
          ),
        ),
      h.div
        .class(
          cn(
            'relative flex min-h-0 min-w-0 flex-1 flex-col',
            // Else a page being previewed takes the files dragged over it.
            model.dragging && '[&_iframe]:pointer-events-none',
          ),
        )
        .onMount(AttachDropZone().pipe(Mount.map(mapDrop)))
        .children(
          model.dragging
            ? h.div
                .class(
                  'pointer-events-none absolute inset-2 z-20 grid place-items-center rounded-2xl border-2 border-dashed border-primary bg-background/90 text-sm font-medium',
                )
                .children('Drop files to upload')
            : null,
          model.error === null
            ? null
            : h.div.class('px-4 pt-3 md:px-5').children(FieldError(h, model.error)),
          body,
        ),
    )
  },
})
