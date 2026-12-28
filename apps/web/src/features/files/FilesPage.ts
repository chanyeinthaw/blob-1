import { Api, type ApiError } from '@blob-1/client/api'
import type {
  FileDetail,
  FilesPage as FilesPagePayload,
  FileUse,
  StoredFile,
} from '@blob-1/contracts'
import { Effect, Queue, Schema, Stream } from 'effect'
import { HttpClient } from 'effect/http'
import { AsyncResult } from 'effect/reactivity'
import { Command, Mount, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import {
  ArrowUpIcon,
  ChevronLeftIcon,
  FolderIcon,
  GlobeIcon,
  InboxIcon,
  ListChecksIcon,
  MessageSquareIcon,
  SearchIcon,
  UploadIcon,
} from '~/components/icons'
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
import { buttonClass, inputClass } from '~/components/ui/styles'
import { AttachDropZone, type DropZoneEvent } from '~/features/webchat/chatMounts'
import {
  ChatHistoryQuery,
  FileQuery,
  FilesQuery,
  InvalidateQueries,
  queryErrorMessage,
  queryValue,
} from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'
import { AppNavigation, AppRoute } from '~/routes'

import {
  downloadUrl,
  fileIcon,
  fileKind,
  formatBytes,
  isImageFile,
  openUrl,
  previewUrl,
} from './fileLook'
import { uploadFile } from './upload'

const PAGE_SIZE = 60

const FilesFilter = Schema.Literals(['all', 'you', 'agent', 'public'])
type FilesFilter = typeof FilesFilter.Type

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

const FilesMessage = UiSchema.TaggedEnum({
  RefreshRequested: {},
  Typed: { value: Schema.String },
  ChangedFilter: { filter: FilesFilter },
  ClickedMore: {},
  SetDragging: { active: Schema.Boolean },
  ChoseFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  Uploading: { event: UploadEvent },
  ClickedBack: {},
  SelectedChanged: {},
  Changed: { action: Schema.Literals(['publish', 'unpublish', 'delete']) },
  ChangeDone: { error: Schema.NullOr(Schema.String), deleted: Schema.Boolean },
  CopiedLink: { url: Schema.String },
  TypedQuestion: { value: Schema.String },
  Asked: {},
  AskDone: { error: Schema.NullOr(Schema.String) },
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
  args: { id: Schema.String, action: Schema.Literals(['publish', 'unpublish', 'delete']) },
  success: FilesMessage,
  invalidates: () => [FilesQuery, FileQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id, action }) =>
        api.request(`files.${action}`, { id }).pipe(
          Effect.match({
            onSuccess: () => FilesMessage.ChangeDone({ error: null, deleted: action === 'delete' }),
            onFailure: err =>
              FilesMessage.ChangeDone({ error: formatApiError(err), deleted: false }),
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

/** Asks the agent in the chat, with the file attached. */
export class AskAboutFile extends Command.Service<AskAboutFile>()('files/Ask', {
  args: { id: Schema.String, text: Schema.String },
  success: FilesMessage,
  invalidates: () => [ChatHistoryQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id, text }) =>
        api.request('chat.send', { text, files: [id] }).pipe(
          Effect.match({
            onSuccess: () => FilesMessage.AskDone({ error: null }),
            onFailure: err => FilesMessage.AskDone({ error: formatApiError(err) }),
          }),
        )
    }),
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

const sourceLabel = (file: StoredFile) => (file.source === 'agent' ? 'Agent' : 'You')

function thumbnail(h: H, file: StoredFile, size: 'row' | 'title') {
  const box = size === 'row' ? 'size-9 md:size-7' : 'size-11 md:size-10'
  return isImageFile(file)
    ? h.img
        .attrs({ src: previewUrl(file.id), alt: '', loading: 'lazy', draggable: 'false' })
        .class(cn('shrink-0 rounded-[6px] border border-border object-cover', box))
    : h.span.class(cn('grid shrink-0 place-items-center rounded-[6px] bg-secondary', box)).children(
        fileIcon(h, file.name, {
          className: size === 'row' ? 'size-4 text-muted-foreground' : 'size-5 text-foreground/70',
          strokeWidth: 1.75,
        }),
      )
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
        'flex h-14 w-full items-center gap-3 rounded-[8px] px-2 hover:bg-accent md:h-11 md:gap-2.5',
        active && 'md:bg-accent',
        focusRingClassName,
      ),
    )
    .children(
      thumbnail(h, file, 'row'),
      h.span
        .class('flex min-w-0 flex-1 flex-col')
        .children(
          h.span.class('truncate text-[16px] font-medium md:text-[13px]').children(file.name),
          h.span
            .class('truncate text-[13px] text-muted-foreground md:text-[11px]')
            .children(`${sourceLabel(file)} · ${formatBytes(file.size)}`),
        ),
      file.isPublic
        ? GlobeIcon(h, { className: 'size-3.5 shrink-0 text-muted-foreground', strokeWidth: 1.75 })
        : null,
    )
}

function searchField(h: H, value: string) {
  return h.label
    .class(
      'flex h-10 items-center gap-2 rounded-[10px] bg-secondary px-3 md:h-7 md:rounded-[7px] md:px-2',
    )
    .children(
      SearchIcon(h, { className: 'size-3.5 shrink-0 text-muted-foreground' }),
      h.input
        .attrs({ type: 'search', 'aria-label': 'Search files', placeholder: 'Search' })
        .value(value)
        .class(
          'h-full min-w-0 flex-1 bg-transparent text-[16px] outline-none md:text-[13px] [&::-webkit-search-cancel-button]:hidden',
        )
        .on('input', event => FilesMessage.Typed({ value: event.value })),
    )
}

function filterTabs(h: H, filter: FilesFilter) {
  return h.div
    .attrs({ role: 'tablist', 'aria-label': 'Files' })
    .class('grid grid-cols-4 gap-0.5 rounded-[10px] bg-secondary p-0.5 md:rounded-[7px]')
    .children(
      FILTERS.map(({ id, label }) =>
        h.button
          .key(id)
          .attrs({ type: 'button', role: 'tab', 'aria-selected': id === filter ? 'true' : 'false' })
          .class(
            cn(
              'h-8 rounded-[8px] text-[14px] font-medium md:h-6 md:rounded-[5px] md:text-xs',
              id === filter
                ? 'bg-card text-foreground shadow-[var(--shadow-card)]'
                : 'text-muted-foreground hover:text-foreground',
              focusRingClassName,
            ),
          )
          .on('click', FilesMessage.ChangedFilter({ filter: id }))
          .children(label),
      ),
    )
}

function groupedRows(h: H, files: ReadonlyArray<StoredFile>, shownId: string | null) {
  return files.flatMap((file, i) => {
    const day = dayLabel(file.createdAt)
    const previous = files[i - 1]
    const row = listRow(h, file, file.id === shownId)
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

function uploadButton(h: H, disabled: boolean) {
  return h.label
    .class(
      cn(
        buttonClass({ size: 'sm' }),
        'cursor-pointer focus-within:ring-2 focus-within:ring-ring/60 focus-within:ring-inset',
        disabled && 'pointer-events-none opacity-50',
      ),
    )
    .children(
      UploadIcon(h, { className: 'size-3.5' }),
      'Upload',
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

function fileActions(h: H, detail: FileDetail, busy: boolean) {
  const { file, url } = detail
  return h.div.class('flex shrink-0 items-center gap-1').children(
    h.a
      .attrs({ href: openUrl(file.id), target: '_blank', rel: 'noreferrer' })
      .class(buttonClass({ variant: 'outline', size: 'sm' }))
      .children('Open'),
    h.a
      .attrs({
        href: downloadUrl(file.id),
        download: file.name,
        'aria-label': `Download ${file.name}`,
      })
      .class(buttonClass({ variant: 'outline', size: 'sm' }))
      .children('Download'),
    url === null
      ? ConfirmDialog(h, {
          key: `publish-${file.id}`,
          props: {
            title: `Make a public link to ${file.name}?`,
            detail: 'Anyone who has the link can open the file.',
            confirmLabel: 'Make link',
            confirmVariant: 'default',
            triggerLabel: 'Public link',
            triggerVariant: 'outline',
            triggerSize: 'sm',
            disabled: busy,
          },
          onEmit: { Confirmed: () => FilesMessage.Changed({ action: 'publish' }) },
        })
      : null,
    ConfirmDialog(h, {
      key: `delete-${file.id}`,
      props: {
        title: `Delete ${file.name}?`,
        detail: 'It is also deleted from the chats it is in and from the backup storage.',
        confirmLabel: 'Delete',
        triggerAriaLabel: `Delete ${file.name}`,
        triggerVariant: 'ghost',
        triggerSize: 'icon-xs',
        icon: 'trash-2',
        tooltip: 'Delete',
        disabled: busy,
      },
      onEmit: { Confirmed: () => FilesMessage.Changed({ action: 'delete' }) },
    }),
  )
}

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

function askForm(h: H, model: { readonly question: string; readonly asking: boolean }) {
  return h.form
    .class('flex shrink-0 items-center gap-2 border-t border-border/70 px-4 py-3 md:px-5')
    .on('submit', FilesMessage.Asked())
    .children(
      h.input
        .attrs({
          type: 'text',
          'aria-label': 'Ask about this file',
          placeholder: 'Ask about this file…',
        })
        .value(model.question)
        .class(inputClass())
        .on('input', ({ value }) => FilesMessage.TypedQuestion({ value })),
      h.button
        .attrs({ type: 'submit', 'aria-label': 'Ask' })
        .disabled(model.asking || model.question.trim() === '')
        .class(buttonClass({ size: 'icon-lg' }))
        .children(ArrowUpIcon(h, { className: 'size-4' })),
    )
}

/** What the agent knows about a file. */
function knownAbout(
  h: H,
  detail: FileDetail,
  model: { readonly question: string; readonly asking: boolean; readonly busy: boolean },
) {
  const { file, facts, uses, url } = detail
  const meta = [
    fileKind(file.name),
    formatBytes(file.size),
    sourceLabel(file),
    dayLabel(file.createdAt),
    ...(file.isCopied ? ['Backed up'] : []),
  ]
  return h.div
    .class('flex min-h-0 flex-1 flex-col')
    .children(
      h.div
        .class(
          'flex flex-wrap items-center gap-3 border-b border-border/70 px-4 py-3.5 md:flex-nowrap md:px-5',
        )
        .children(
          thumbnail(h, file, 'title'),
          h.div
            .class('min-w-0 flex-1')
            .children(
              h.h2.class('truncate text-[16px] font-semibold').children(file.name),
              h.p.class('mt-0.5 truncate text-xs text-muted-foreground').children(meta.join(' · ')),
            ),
          fileActions(h, detail, model.busy),
        ),
      h.div
        .class('flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 py-5 md:px-5')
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
          url === null ? null : publicLink(h, url, model.busy),
          uses.length === 0 ? null : usedIn(h, uses),
        ),
      askForm(h, model),
    )
}

/** The files under the search, or why there are none. */
function fileList(
  h: H,
  result: AsyncResult.AsyncResult<FilesPagePayload, ApiError>,
  narrowed: { readonly words: string; readonly filter: FilesFilter },
  shownId: string | null,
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
    return h.p
      .class('px-2 py-6 text-center text-[15px] text-muted-foreground md:text-[13px]')
      .children(
        narrowed.filter === 'public' && narrowed.words === ''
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
  model: { readonly question: string; readonly asking: boolean; readonly busy: boolean },
  shownId: string | null,
) {
  const detail = queryValue(result)
  if (detail !== undefined && detail.file.id === shownId) return knownAbout(h, detail, model)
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
  model: {
    readonly words: string
    readonly filter: FilesFilter
    readonly question: string
    readonly asking: boolean
    readonly busy: boolean
  },
  selected: string | null,
) {
  const shownId = selected ?? queryValue(queries.files)?.files[0]?.id ?? null
  return h.div
    .class('flex min-h-0 min-w-0 flex-1')
    .children(
      h.div
        .class(
          cn(
            'w-full min-w-0 flex-col md:flex md:w-[290px] md:shrink-0 md:border-r md:border-border/70',
            selected === null ? 'flex' : 'hidden',
          ),
        )
        .children(
          h.div
            .class('flex shrink-0 flex-col gap-2 px-3 pt-3 pb-1 md:px-2.5 md:pt-2.5')
            .children(searchField(h, model.words), filterTabs(h, model.filter)),
          h.div
            .class('min-h-0 flex-1 overflow-y-auto px-2 pb-4')
            .children(fileList(h, queries.files, model, shownId)),
        ),
      h.div
        .class(cn('min-w-0 flex-1 flex-col md:flex', selected === null ? 'hidden' : 'flex'))
        .children(details(h, queries.detail, model, shownId)),
    )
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
    question: Schema.String,
    asking: Schema.Boolean,
    busy: Schema.Boolean,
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
    question: '',
    asking: false,
    busy: false,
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
    ClickedBack: $ => $.run(AppNavigation.Files.push().pipe(Command.asNoop)),
    SelectedChanged: $ => $.evolve({ question: '', error: null }),
    Changed: ($, { action }) => {
      const id = queryValue($.queries.detail)?.file.id
      if (id === undefined || $.model.busy) return $.model
      return $.evolve({ busy: true, error: null }).run(ChangeFile.make({ id, action }))
    },
    ChangeDone: ($, { error, deleted }) => {
      const next = $.evolve({ busy: false, error })
      return deleted ? next.run(AppNavigation.Files.replace().pipe(Command.asNoop)) : next
    },
    CopiedLink: ($, { url }) => $.run(CopyFileLink.make({ url }).pipe(Command.asNoop)),
    TypedQuestion: ($, { value }) => $.evolve({ question: value }),
    Asked: $ => {
      const id = queryValue($.queries.detail)?.file.id
      const text = $.model.question.trim()
      if (id === undefined || text === '' || $.model.asking) return $.model
      return $.evolve({ asking: true, error: null }).run(AskAboutFile.make({ id, text }))
    },
    AskDone: ($, { error }) =>
      error === null
        ? $.evolve({ asking: false, question: '' }).run(
            AppNavigation.Chat.push().pipe(Command.asNoop),
          )
        : $.evolve({ asking: false, error }),
  },
  view: (h, model) => {
    const page = queryValue(h.queries.files)
    const isEmpty = page?.files.length === 0 && model.words.trim() === '' && model.filter === 'all'
    const { selected } = h.props

    const body = isEmpty
      ? EmptyState(h, {
          icon: FolderIcon,
          text: 'No files yet',
          action: uploadButton(h, model.upload !== null),
        })
      : split(h, h.queries, model, selected)

    return Framed(
      h,
      TitleStrip(h, 'Files', [
        h.span
          .class('min-w-0 truncate text-xs text-muted-foreground tabular-nums')
          .children(uploadLabel(model.upload)),
        ...(selected === null
          ? []
          : [
              h.button
                .attrs({ type: 'button' })
                .class(buttonClass({ variant: 'ghost', size: 'sm', className: 'md:hidden' }))
                .on('click', FilesMessage.ClickedBack())
                .children(ChevronLeftIcon(h, { className: 'size-4' }), 'All files'),
            ]),
        ...(isEmpty ? [] : [uploadButton(h, model.upload !== null)]),
      ]),
      h.div
        .class('relative flex min-h-0 min-w-0 flex-1 flex-col')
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
