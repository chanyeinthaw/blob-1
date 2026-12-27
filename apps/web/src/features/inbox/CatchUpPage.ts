import { InboxIcon } from '~/components/icons'
import { Api } from '@blob-1/client/api'
import { CatchUpItem, CatchUpMessage, type CatchUpOverview } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import {
  FieldError,
  Framed,
  EmptyState,
  PageError,
  focusRingClassName,
} from '~/components/layout/Page'
import { LinesSkeleton, ListSkeleton } from '~/components/layout/Skeleton'
import { PhoneHeader } from '~/components/layout/Phone'
import { MarkdownView } from '~/components/ui/Markdown'
import { buttonClass, inputClass } from '~/components/ui/styles'
import {
  CatchUpListQuery,
  CatchUpOverviewQuery,
  InvalidateQueries,
  queryErrorMessage,
  queryValue,
} from '~/lib/queries'
import { type DisplayableError, formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'
import { AppNavigation, AppRoute } from '~/routes'

import { filterOptions, inboxTabClass, inboxTabCountClass, inboxTabsClassName } from './inboxTabs'

const PAGE_SIZE = 40

const Brief = Schema.Struct({ text: Schema.String, upToId: Schema.Int })

const CatchUpMessages = UiSchema.TaggedEnum({
  RetryRequested: {},
  PickedChannel: { channelId: Schema.NullOr(Schema.String) },
  Toggled: { id: Schema.Int },
  LoadedMessages: { id: Schema.Int, messages: Schema.Array(CatchUpMessage) },
  ClickedLoadOlder: {},
  LoadedOlder: {
    channelId: Schema.NullOr(Schema.String),
    items: Schema.Array(CatchUpItem),
    hasMore: Schema.Boolean,
  },
  ClickedBrief: {},
  BriefWritten: { brief: Brief },
  ClosedBrief: {},
  MarkedAllRead: { upToId: Schema.Int },
  StartedAsking: { id: Schema.NullOr(Schema.Int) },
  TypedQuestion: { value: Schema.String },
  Asked: {},
  AskSent: {},
  Failed: { error: Schema.String },
})

export class FetchCatchUpMessages extends Command.Service<FetchCatchUpMessages>()(
  'catchup/FetchMessages',
  { args: { id: Schema.Int }, success: CatchUpMessages },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id }) =>
        api.request('catchup.messages', { id }).pipe(
          Effect.match({
            onSuccess: ({ messages }) => CatchUpMessages.LoadedMessages({ id, messages }),
            onFailure: err => CatchUpMessages.Failed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class FetchCatchUpOlder extends Command.Service<FetchCatchUpOlder>()('catchup/FetchOlder', {
  args: { before: Schema.Int, channelId: Schema.NullOr(Schema.String) },
  success: CatchUpMessages,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ before, channelId }) =>
        api.request('catchup.list', { before, limit: PAGE_SIZE, channelId }).pipe(
          Effect.match({
            onSuccess: page => CatchUpMessages.LoadedOlder({ channelId, ...page }),
            onFailure: err => CatchUpMessages.Failed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class MarkCatchUpRead extends Command.Service<MarkCatchUpRead>()('catchup/MarkRead', {
  args: {
    id: Schema.optional(Schema.Int),
    upToId: Schema.optional(Schema.Int),
    channelId: Schema.optional(Schema.String),
  },
  invalidates: () => [CatchUpListQuery, CatchUpOverviewQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return args => api.request('catchup.markRead', args).pipe(Effect.ignore)
    }),
  )
}

export class WriteBrief extends Command.Service<WriteBrief>()('catchup/WriteBrief', {
  success: CatchUpMessages,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return () =>
        api.request('catchup.brief', {}).pipe(
          Effect.match({
            onSuccess: brief => CatchUpMessages.BriefWritten({ brief }),
            onFailure: err => CatchUpMessages.Failed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class AskAboutCatchUp extends Command.Service<AskAboutCatchUp>()('catchup/Ask', {
  args: { text: Schema.String },
  success: CatchUpMessages,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ text }) =>
        api.request('chat.send', { text }).pipe(
          Effect.match({
            onSuccess: () => CatchUpMessages.AskSent(),
            onFailure: err => CatchUpMessages.Failed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

function shortDate(iso: string): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  const time = { hour: 'numeric', minute: '2-digit' } as const
  return at.toDateString() === new Date().toDateString()
    ? at.toLocaleTimeString(undefined, time)
    : at.toLocaleString(undefined, { month: 'short', day: 'numeric', ...time })
}

const countLabel = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`

type H = Html.H<typeof CatchUpMessages.Type>

/** The Inbox's own tabs, as links back to it. */
function tabs(h: H, unread: number) {
  return h.div
    .attrs({ role: 'tablist', 'aria-label': 'Inbox' })
    .class(inboxTabsClassName)
    .children(
      ...filterOptions.map(option =>
        h.a
          .key(option.id)
          .attrs({
            href: AppRoute.Inbox.href({
              search: option.id === 'all' ? {} : { filter: option.id },
            }),
            role: 'tab',
            'aria-selected': 'false',
          })
          .class(inboxTabClass(false))
          .children(option.label),
      ),
      h.span
        .attrs({ role: 'tab', 'aria-selected': 'true' })
        .class(inboxTabClass(true))
        .children(
          h.span.children('Catch Up'),
          unread > 0 ? h.span.class(inboxTabCountClass(true)).children(String(unread)) : null,
        ),
    )
}

function channelButton(
  h: H,
  options: {
    readonly channelId: string | null
    readonly label: string
    readonly unread: number
    readonly active: boolean
  },
) {
  return h.button
    .key(options.channelId ?? 'every')
    .attrs({ type: 'button', 'aria-pressed': options.active ? 'true' : 'false' })
    .class(
      cn(
        'flex h-7 w-full items-center gap-2 rounded-[7px] px-2.5 text-left text-xs transition-colors',
        focusRingClassName,
        options.active
          ? 'bg-nav-active text-foreground'
          : 'text-muted-foreground hover:bg-accent hover:text-foreground',
      ),
    )
    .on('click', CatchUpMessages.PickedChannel({ channelId: options.channelId }))
    .children(
      h.span.class('min-w-0 flex-1 truncate').children(options.label),
      options.unread > 0
        ? h.span
            .class('text-[11px] font-medium text-primary tabular-nums')
            .children(String(options.unread))
        : null,
    )
}

function channelList(h: H, overview: CatchUpOverview, channelId: string | null) {
  const servers = [...new Set(overview.places.map(place => place.server))]
  return h.nav
    .attrs({ 'aria-label': 'Channels' })
    .class('hidden min-h-0 flex-1 flex-col overflow-y-auto px-2 pb-2 md:flex')
    .children(
      channelButton(h, {
        channelId: null,
        label: 'Everything',
        unread: overview.unread,
        active: channelId === null,
      }),
      ...servers.map(server =>
        h.div
          .key(server)
          .class('mt-3')
          .children(
            h.h2
              .class('truncate px-2.5 pb-1 text-[11px] font-medium text-muted-foreground')
              .children(server || 'Direct'),
            ...overview.places
              .filter(place => place.server === server)
              .map(place =>
                channelButton(h, {
                  channelId: place.channelId,
                  label: place.channel,
                  unread: place.unread,
                  active: channelId === place.channelId,
                }),
              ),
          ),
      ),
    )
}

function summaryCard(
  h: H,
  overview: CatchUpOverview,
  model: { readonly briefing: boolean; readonly brief: typeof Brief.Type | null },
  newestId: number,
) {
  if (model.brief !== null) {
    const { text, upToId } = model.brief
    return h.section
      .class('rounded-[10px] border border-border bg-card p-4 shadow-[var(--shadow-card)]')
      .children(
        text === ''
          ? h.p.class('text-[14px] text-muted-foreground').children('Nothing new.')
          : MarkdownView(h, text, 'text-[15px] leading-[1.55] md:text-[13px]'),
        overview.told > 0
          ? h.p
              .class('mt-3 text-xs text-muted-foreground')
              .children(`Already told you: ${countLabel(overview.told, 'thing')}`)
          : null,
        h.div.class('mt-3 flex gap-2').children(
          text === ''
            ? null
            : h.button
                .attrs({ type: 'button' })
                .class(buttonClass({ size: 'sm' }))
                .on('click', CatchUpMessages.MarkedAllRead({ upToId }))
                .children('Mark All Read'),
          h.button
            .attrs({ type: 'button' })
            .class(buttonClass({ variant: 'ghost', size: 'sm' }))
            .on('click', CatchUpMessages.ClosedBrief())
            .children('Close'),
        ),
      )
  }
  if (overview.unread === 0) return null
  const since =
    overview.since === null ? '' : shortDate(new Date(overview.since * 1000).toISOString())
  const details = [
    `${countLabel(overview.messages, 'message')} in ${countLabel(overview.channels, 'channel')}`,
    ...(overview.woke > 0
      ? [`woke Blob-1 ${overview.woke === 1 ? 'once' : `${overview.woke} times`}`]
      : []),
  ]
  return h.section
    .class('flex flex-wrap items-center gap-3 rounded-[10px] bg-primary/8 px-4 py-3')
    .children(
      h.div
        .class('mr-auto min-w-0')
        .children(
          h.p.class('text-[14px] font-medium md:text-[13px]').children(`Since ${since}`),
          h.p.class('text-xs text-muted-foreground').children(details.join(' · ')),
        ),
      h.button
        .attrs({ type: 'button' })
        .disabled(model.briefing)
        .class(buttonClass({ size: 'sm' }))
        .on('click', CatchUpMessages.ClickedBrief())
        .children(model.briefing ? 'Reading…' : 'Catch Me Up'),
      h.button
        .attrs({ type: 'button' })
        .class(buttonClass({ variant: 'outline', size: 'sm' }))
        .on('click', CatchUpMessages.MarkedAllRead({ upToId: newestId }))
        .children('Mark All Read'),
    )
}

function tag(h: H, item: CatchUpItem) {
  if (item.toldId !== null)
    return h.a
      .attrs({ href: AppRoute.InboxItem.href({ params: { id: String(item.toldId) } }) })
      .class(
        cn(
          'shrink-0 rounded-[5px] bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary hover:underline',
          focusRingClassName,
        ),
      )
      .children('Told you')
  if (!item.woke) return null
  return h.span
    .class('shrink-0 rounded-[5px] bg-secondary px-1.5 py-0.5 text-[11px] text-muted-foreground')
    .children('Woke Blob-1')
}

function itemRow(
  h: H,
  item: CatchUpItem,
  model: {
    readonly openIds: ReadonlyArray<number>
    readonly messages: Readonly<Record<string, ReadonlyArray<CatchUpMessage>>>
    readonly askingId: number | null
    readonly question: string
    readonly sending: boolean
  },
) {
  const open = model.openIds.includes(item.id)
  const messages = model.messages[String(item.id)]
  return h.li
    .key(String(item.id))
    .class('rounded-[10px] border border-border bg-card shadow-[var(--shadow-card)]')
    .children(
      h.div
        .class('flex items-center gap-2 px-4 pt-3')
        .children(
          item.read
            ? null
            : h.span
                .attrs({ role: 'img', 'aria-label': 'Unread' })
                .class('size-2 shrink-0 rounded-full bg-primary'),
          h.p
            .class('min-w-0 truncate text-[14px] font-medium md:text-[13px]')
            .children(
              item.channel,
              item.server === ''
                ? null
                : h.span.class('font-normal text-muted-foreground').children(` · ${item.server}`),
            ),
          h.span
            .class('mr-auto shrink-0 text-xs text-muted-foreground')
            .children(shortDate(item.lastDate)),
          tag(h, item),
        ),
      h.div
        .class('px-4 pt-1.5')
        .children(
          MarkdownView(
            h,
            item.summary || 'Summarizing…',
            'text-[15px] leading-[1.5] [overflow-wrap:anywhere] md:text-[13px]',
          ),
        ),
      h.button
        .attrs({ type: 'button', 'aria-expanded': open ? 'true' : 'false' })
        .class(cn('block w-full rounded-[10px] px-4 pt-1 pb-3 text-left', focusRingClassName))
        .on('click', CatchUpMessages.Toggled({ id: item.id }))
        .children(
          h.span
            .class('text-xs text-muted-foreground')
            .children(open ? 'Hide messages' : countLabel(item.count, 'message')),
        ),
      open
        ? h.div.class('flex flex-col gap-3 border-t border-border/70 px-4 py-3').children(
            messages === undefined
              ? LinesSkeleton(h)
              : h.ol.class('flex flex-col gap-2').children(
                  messages.map((message, index) =>
                    h.li
                      .key(String(index))
                      .class('text-[14px] leading-[1.5] [overflow-wrap:anywhere] md:text-[13px]')
                      .children(
                        h.span.class('font-medium').children(message.author),
                        h.time
                          .class('mx-1.5 text-[11px] text-muted-foreground')
                          .children(shortDate(message.date)),
                        h.span.class('whitespace-pre-wrap').children(message.text),
                      ),
                  ),
                ),
            model.askingId === item.id
              ? h.form
                  .class('flex items-center gap-2')
                  .on('submit', CatchUpMessages.Asked())
                  .children(
                    h.input
                      .attrs({
                        type: 'text',
                        'aria-label': 'Question for Blob-1',
                        placeholder: 'Ask about these messages…',
                        autofocus: 'autofocus',
                      })
                      .value(model.question)
                      .class(cn(inputClass(), 'flex-1'))
                      .on('input', ({ value }) => CatchUpMessages.TypedQuestion({ value })),
                    h.button
                      .attrs({ type: 'submit' })
                      .disabled(model.sending || model.question.trim() === '')
                      .class(buttonClass({ size: 'sm' }))
                      .children('Ask'),
                  )
              : h.div.class('flex gap-2').children(
                  item.url === ''
                    ? null
                    : h.a
                        .attrs({ href: item.url, target: '_blank', rel: 'noreferrer' })
                        .class(buttonClass({ variant: 'outline', size: 'sm' }))
                        .children(
                          item.url.includes('.slack.com/') ? 'Open in Slack' : 'Open in Discord',
                        ),
                  h.button
                    .attrs({ type: 'button' })
                    .class(buttonClass({ variant: 'outline', size: 'sm' }))
                    .on('click', CatchUpMessages.StartedAsking({ id: item.id }))
                    .children('Ask Blob-1'),
                ),
          )
        : null,
    )
}

function olderButton(h: H, loading: boolean) {
  return h.button
    .attrs({ type: 'button' })
    .disabled(loading)
    .class(buttonClass({ variant: 'ghost', size: 'sm' }))
    .on('click', CatchUpMessages.ClickedLoadOlder())
    .children(loading ? 'Loading…' : 'Load earlier')
}

function itemList(
  h: H,
  items: ReadonlyArray<CatchUpItem>,
  model: Parameters<typeof itemRow>[2] & { readonly loadingOlder: boolean },
  hasMore: boolean,
) {
  if (items.length === 0)
    return EmptyState(h, {
      icon: InboxIcon,
      text: 'Nothing here yet',
      className: 'py-20 md:py-40',
    })
  return h.div
    .class('contents')
    .children(
      h.ul.class('flex flex-col gap-2.5').children(items.map(item => itemRow(h, item, model))),
      hasMore ? olderButton(h, model.loadingOlder) : null,
    )
}

function listError(h: H, result: AsyncResult.AsyncResult<unknown, DisplayableError>) {
  if (!AsyncResult.isFailure(result)) return ListSkeleton(h)
  return PageError(
    h,
    queryErrorMessage(result, 'Failed to load Catch Up'),
    CatchUpMessages.RetryRequested(),
  )
}

/** The page's items, then the older ones loaded after it. */
function mergeItems(items: ReadonlyArray<CatchUpItem>, older: ReadonlyArray<CatchUpItem>) {
  const known = new Set(items.map(item => item.id))
  return [...items, ...older.filter(item => !known.has(item.id))]
}

export const CatchUpPage = Html.component({
  name: 'CatchUpPage',
  model: Schema.Struct({
    channelId: Schema.NullOr(Schema.String),
    openIds: Schema.Array(Schema.Int),
    messages: Schema.Record(Schema.String, Schema.Array(CatchUpMessage)),
    older: Schema.Array(CatchUpItem),
    olderHasMore: Schema.NullOr(Schema.Boolean),
    loadingOlder: Schema.Boolean,
    briefing: Schema.Boolean,
    brief: Schema.NullOr(Brief),
    askingId: Schema.NullOr(Schema.Int),
    question: Schema.String,
    sending: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: CatchUpMessages,
  queries: {
    overview: { query: CatchUpOverviewQuery, args: () => ({}) },
    list: {
      query: CatchUpListQuery,
      args: ({ model }) => ({ limit: PAGE_SIZE, channelId: model.channelId }),
    },
  },
}).make({
  init: () => ({
    channelId: null,
    openIds: [],
    messages: {},
    older: [],
    olderHasMore: null,
    loadingOlder: false,
    briefing: false,
    brief: null,
    askingId: null,
    question: '',
    sending: false,
    error: null,
  }),
  update: {
    RetryRequested: $ => $.run(InvalidateQueries.make({ keys: ['catchup'] })),
    PickedChannel: ($, { channelId }) =>
      $.evolve({ channelId, openIds: [], older: [], olderHasMore: null, askingId: null }),
    Toggled: ($, { id }) => {
      if ($.model.openIds.includes(id))
        return $.evolve({ openIds: $.model.openIds.filter(other => other !== id) })
      return $.evolve({ openIds: [...$.model.openIds, id] })
        .run(FetchCatchUpMessages.make({ id }))
        .run(MarkCatchUpRead.make({ id }))
    },
    LoadedMessages: ($, { id, messages }) =>
      $.evolve({ messages: { ...$.model.messages, [String(id)]: messages } }),
    ClickedLoadOlder: $ => {
      const listed = queryValue($.queries.list)?.items ?? []
      const last = $.model.older.at(-1) ?? listed.at(-1)
      if (last === undefined || $.model.loadingOlder) return $.model
      return $.evolve({ loadingOlder: true }).run(
        FetchCatchUpOlder.make({ before: last.id, channelId: $.model.channelId }),
      )
    },
    LoadedOlder: ($, { channelId, items, hasMore }) =>
      channelId === $.model.channelId
        ? $.evolve({
            older: [...$.model.older, ...items],
            olderHasMore: hasMore,
            loadingOlder: false,
          })
        : $.evolve({ loadingOlder: false }),
    ClickedBrief: $ => $.evolve({ briefing: true, error: null }).run(WriteBrief.make()),
    BriefWritten: ($, { brief }) => $.evolve({ briefing: false, brief }),
    ClosedBrief: $ => $.evolve({ brief: null }),
    MarkedAllRead: ($, { upToId }) =>
      $.evolve({ brief: null }).run(MarkCatchUpRead.make({ upToId })),
    StartedAsking: ($, { id }) => $.evolve({ askingId: id, question: '' }),
    TypedQuestion: ($, { value }) => $.evolve({ question: value }),
    Asked: $ => {
      const question = $.model.question.trim()
      const id = $.model.askingId
      const listed = [...(queryValue($.queries.list)?.items ?? []), ...$.model.older]
      const item = listed.find(other => other.id === id)
      if (question === '' || item === undefined || $.model.sending) return $.model
      const text = `About the messages i${item.id} in ${item.channel}: ${question}`
      return $.evolve({ sending: true, error: null }).run(AskAboutCatchUp.make({ text }))
    },
    AskSent: $ =>
      $.evolve({ sending: false, askingId: null, question: '' }).run(
        AppNavigation.Chat.push().pipe(Command.asNoop),
      ),
    Failed: ($, { error }) =>
      $.evolve({ error, briefing: false, sending: false, loadingOlder: false }),
  },
  view: (h, model) => {
    const overview = queryValue(h.queries.overview)
    const page = queryValue(h.queries.list)
    const items = mergeItems(page?.items ?? [], model.older)
    return Framed(
      h,
      h.header
        .class('hidden h-[38px] shrink-0 items-center md:flex')
        .children(
          h.h1.class('pl-[9px] text-[13px] font-semibold text-foreground').children('Inbox'),
        ),
      h.div
        .class('flex min-h-0 min-w-0 flex-1 flex-col md:flex-row')
        .children(
          h.aside
            .class(
              'flex shrink-0 flex-col md:min-h-0 md:w-[310px] md:border-r md:border-border/70 md:pt-2.5',
            )
            .children(
              PhoneHeader(h, { middle: h.h1.children('Inbox') }),
              tabs(h, overview?.unread ?? 0),
              overview === undefined ? null : channelList(h, overview, model.channelId),
            ),
          h.div
            .class(
              'min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain pb-[env(safe-area-inset-bottom)]',
            )
            .children(
              h.div
                .class('mx-auto flex w-full max-w-[680px] flex-col gap-3 px-4 py-4 md:px-6')
                .children(
                  overview === undefined
                    ? null
                    : summaryCard(h, overview, model, items[0]?.id ?? 0),
                  model.error === null ? null : FieldError(h, model.error),
                  page === undefined
                    ? listError(h, h.queries.list)
                    : itemList(h, items, model, model.olderHasMore ?? page.hasMore),
                ),
            ),
        ),
    )
  },
})
