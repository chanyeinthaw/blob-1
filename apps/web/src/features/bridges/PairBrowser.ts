import { Api } from '@blob-1/client/api'
import { Effect, Schema, Stream } from 'effect'
import { Command, Subscription, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { CheckIcon, CopyIcon, DownloadIcon } from '~/components/icons'
import { buttonClass } from '~/components/ui/styles'
import { BridgesQuery, queryValue } from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'

const PairMessage = UiSchema.TaggedEnum({
  Renewed: {},
  Started: { code: Schema.String, expiresAt: Schema.Finite },
  Ticked: {},
  ClickedCopy: {},
  Copied: { ok: Schema.Boolean },
  ClickedClose: {},
  Failed: { error: Schema.String },
})

const PairEvents = UiSchema.TaggedEnum({ Closed: {} })

export class StartBridgeCode extends Command.Service<StartBridgeCode>()('bridges/StartCode', {
  success: PairMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return () =>
        api.request('bridges.startCode', {}).pipe(
          Effect.match({
            onSuccess: reply => PairMessage.Started(reply),
            onFailure: err => PairMessage.Failed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

const CopyLink = Command.make('bridges/CopyLink', { args: { link: Schema.String } }, ({ link }) =>
  Effect.isSuccess(Effect.tryPromise(() => navigator.clipboard.writeText(link))).pipe(
    Effect.map(ok => PairMessage.Copied({ ok })),
  ),
)

const linkOf = (code: string) => `${window.location.origin}/pair#${code}`

type H = Html.H<typeof PairMessage.Type>

interface State {
  readonly code: string | null
  readonly expiresAt: number
  readonly now: number
  readonly copied: boolean
  readonly error: string | null
}

const secondsLeft = ({ expiresAt, now }: State) => Math.max(0, Math.ceil(expiresAt - now / 1000))

/** Copies the link, or makes a new one when there is none that works. */
function mainButton(h: H, state: State) {
  const isOver = state.code === null ? state.error !== null : secondsLeft(state) === 0
  if (isOver) {
    return h.button
      .key('renew')
      .attrs({ type: 'button' })
      .class(buttonClass({ size: 'sm' }))
      .on('click', PairMessage.Renewed())
      .children('New Link')
  }
  return h.button
    .key('copy')
    .attrs({ type: 'button' })
    .disabled(state.code === null)
    .class(buttonClass({ size: 'sm' }))
    .on('click', PairMessage.ClickedCopy())
    .children(
      (state.copied ? CheckIcon : CopyIcon)(h, { className: 'size-3.5' }),
      state.copied ? 'Copied' : 'Copy',
    )
}

function step(h: H, label: string, control: View.Content<typeof PairMessage.Type>) {
  return h.div
    .class('flex min-h-8 items-center justify-between gap-3 text-[15px] md:text-[13px]')
    .children(h.span.children(label), control)
}

function steps(h: H, state: State) {
  const left = secondsLeft(state)
  const isOld = state.code !== null && left === 0
  return h.div.class('flex flex-col gap-3').children(
    step(
      h,
      '1. Install the extension',
      h.a
        .attrs({ href: '/extension.zip', download: 'blob-1-extension.zip' })
        .class(buttonClass({ variant: 'outline', size: 'sm' }))
        .children(DownloadIcon(h, { className: 'size-3.5' }), 'Download'),
    ),
    step(h, '2. Paste this link into it', mainButton(h, state)),
    state.code === null
      ? h.div.attrs({ 'aria-hidden': 'true' }).class('h-[42px] rounded-[8px] bg-muted')
      : h.code
          .class(
            cn(
              'rounded-[8px] bg-muted p-2.5 font-mono text-[13px] [overflow-wrap:anywhere] select-all md:text-xs',
              isOld && 'line-through opacity-50',
            ),
          )
          .children(linkOf(state.code)),
    h.p
      .class('text-[13px] text-muted-foreground tabular-nums md:text-xs')
      .children(
        isOld
          ? 'This link is too old'
          : `Waiting for it · ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`,
      ),
  )
}

/** The link that pairs a browser, until one has. */
export const PairBrowser = Html.component({
  name: 'PairBrowser',
  props: Schema.Struct({}),
  model: Schema.Struct({
    code: Schema.NullOr(Schema.String),
    expiresAt: Schema.Finite,
    now: Schema.Finite,
    copied: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    /** The browsers there were before. */
    known: Schema.Array(Schema.String),
  }),
  message: PairMessage,
  events: PairEvents,
  queries: { bridges: { query: BridgesQuery, args: () => ({}) } },
}).make({
  init: $ =>
    $.set({
      code: null,
      expiresAt: 0,
      now: Date.now(),
      copied: false,
      error: null,
      known: [],
    }).run(StartBridgeCode.make()),
  subscriptions: () => [
    Subscription.make(
      'bridge-code-tick',
      Stream.tick('1 second').pipe(Stream.as(PairMessage.Ticked())),
    ),
  ],
  update: {
    Renewed: $ => $.evolve({ code: null, copied: false, error: null }).run(StartBridgeCode.make()),
    Started: ($, { code, expiresAt }) =>
      $.evolve({
        code,
        expiresAt,
        now: Date.now(),
        known: queryValue($.queries.bridges)?.browsers.map(browser => browser.id) ?? [],
      }),
    Ticked: $ => $.evolve({ now: Date.now() }),
    ClickedCopy: $ =>
      $.model.code === null ? $.model : $.run(CopyLink.make({ link: linkOf($.model.code) })),
    Copied: ($, { ok }) =>
      ok ? $.evolve({ copied: true, error: null }) : $.evolve({ error: 'Could not copy' }),
    ClickedClose: $ => $.emit(PairEvents.Closed()),
    Failed: ($, { error }) => $.evolve({ error }),
  },
  view: (h, model) => {
    const paired =
      model.code === null
        ? undefined
        : queryValue(h.queries.bridges)?.browsers.find(({ id }) => !model.known.includes(id))
    const title = paired === undefined ? 'Pair a browser' : `${paired.name} is paired`
    return h.section
      .attrs({ 'aria-label': title })
      .class(
        'flex flex-col gap-3 rounded-[10px] border border-border bg-card p-4 shadow-[var(--shadow-card)]',
      )
      .children(
        h.div.class('flex items-center justify-between gap-3').children(
          h.h2
            .attrs({ 'aria-live': 'polite' })
            .class('min-w-0 truncate text-[15px] font-semibold md:text-[13px]')
            .children(title),
          h.button
            .attrs({ type: 'button' })
            .class(buttonClass({ variant: 'ghost', size: 'sm' }))
            .on('click', PairMessage.ClickedClose())
            .children(paired === undefined ? 'Cancel' : 'Done'),
        ),
        paired === undefined ? steps(h, model) : null,
        model.error === null
          ? null
          : h.p
              .attrs({ role: 'alert' })
              .class('text-[13px] text-destructive md:text-xs')
              .children(model.error),
      )
  },
})
