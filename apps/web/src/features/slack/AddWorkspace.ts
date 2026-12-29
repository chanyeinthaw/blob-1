import { Api } from '@blob-1/client/api'
import type { BridgesStatus } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { Command, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Dialog } from 'effect/ui/kit'

import { CheckIcon, ChevronRightIcon, CopyIcon, DownloadIcon, XIcon } from '~/components/icons'
import { EmptyLine, FieldError, focusRingClassName } from '~/components/layout/Page'
import { Switch } from '~/components/ui/Switch'
import { buttonClass, dialogBackdropClass, dialogViewportClass } from '~/components/ui/styles'
import { progressOf } from '~/features/browser/BrowserCards'
import { PageScreen } from '~/features/browser/PageScreen'
import { BridgesQuery, BrowserAsksQuery, queryValue } from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'

const AddMessage = UiSchema.TaggedEnum({
  ChoseSignIn: {},
  ChoseApp: {},
  ChoseBrowser: {},
  StartedPairing: {},
  GotCode: { code: Schema.String, expiresAt: Schema.Finite },
  ClickedCopy: {},
  Copied: { ok: Schema.Boolean },
  StartedSignIn: {},
  ClickedInstall: {},
  Opened: { page: Schema.String },
  ClosedPage: {},
  EndedPage: {},
  Toggled: { id: Schema.String },
  ClickedAdd: {},
  Added: {},
  ClickedClose: {},
  Finished: {},
  Failed: { error: Schema.String },
})

export const AddEvents = UiSchema.TaggedEnum({ Closed: {}, ChoseApp: {} })

export class StartSignIn extends Command.Service<StartSignIn>()('slack/StartSignIn', {
  success: AddMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return () =>
        api.request('bridges.signIn', { service: 'slack' }).pipe(
          Effect.match({
            onSuccess: ({ page }) => AddMessage.Opened({ page }),
            onFailure: err => AddMessage.Failed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class StartPairing extends Command.Service<StartPairing>()('slack/StartPairing', {
  success: AddMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return () =>
        api.request('bridges.startCode', {}).pipe(
          Effect.match({
            onSuccess: made => AddMessage.GotCode(made),
            onFailure: err => AddMessage.Failed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

const CopyLink = Command.make('slack/CopyLink', { args: { link: Schema.String } }, ({ link }) =>
  Effect.isSuccess(Effect.tryPromise(() => navigator.clipboard.writeText(link))).pipe(
    Effect.map(ok => AddMessage.Copied({ ok })),
  ),
)

const linkOf = (code: string) => `${window.location.origin}/pair#${code}`

export class ClosePage extends Command.Service<ClosePage>()('slack/ClosePage', {
  args: { page: Schema.String },
  success: AddMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ page }) =>
        api.request('browser.answer', { id: page, yes: false }).pipe(
          Effect.match({
            onSuccess: () => AddMessage.Finished(),
            // It has ended by itself meanwhile.
            onFailure: () => AddMessage.Finished(),
          }),
        )
    }),
  )
}

export class InstallForSlack extends Command.Service<InstallForSlack>()('slack/InstallBrowser', {
  success: AddMessage,
  invalidates: () => [BrowserAsksQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return () =>
        api.request('browser.install', {}).pipe(
          Effect.match({
            onSuccess: () => AddMessage.Finished(),
            onFailure: err => AddMessage.Failed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class AddSignedIn extends Command.Service<AddSignedIn>()('slack/AddSignedIn', {
  args: { ids: Schema.Array(Schema.String) },
  success: AddMessage,
  invalidates: () => [BridgesQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ ids }) =>
        api.request('bridges.add', { ids }).pipe(
          Effect.match({
            onSuccess: () => AddMessage.Added(),
            onFailure: err => AddMessage.Failed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

type H = Html.H<typeof AddMessage.Type>
type Content = View.Content<typeof AddMessage.Type>

function way(h: H, title: string, note: string, message: typeof AddMessage.Type) {
  return h.button
    .key(title)
    .attrs({ type: 'button' })
    .class(
      cn(
        'flex w-full items-center gap-3 px-4 py-3 text-left first:rounded-t-[10px] last:rounded-b-[10px] hover:bg-accent',
        focusRingClassName,
      ),
    )
    .on('click', message)
    .children(
      h.span
        .class('min-w-0 flex-1')
        .children(
          h.span.class('block text-[15px] font-medium md:text-[13px]').children(title),
          h.span.class('block text-[13px] text-muted-foreground md:text-xs').children(note),
        ),
      ChevronRightIcon(h, { className: 'size-3.5 shrink-0 text-muted-foreground' }),
    )
}

const foot = (h: H, ...buttons: ReadonlyArray<Content>) =>
  h.div.class('flex items-center justify-end gap-2').children(...buttons)

const mainButton = (
  h: H,
  options: Readonly<{ label: string; busy: boolean; message: typeof AddMessage.Type }>,
) =>
  h.button
    .key(options.label)
    .attrs({ type: 'button' })
    .disabled(options.busy)
    .class(buttonClass())
    .on('click', options.message)
    .children(options.label)

function browserStep(h: H, install: string, busy: boolean) {
  return h.button
    .attrs({ type: 'button' })
    .disabled(busy)
    .class(buttonClass())
    .on('click', AddMessage.ClickedInstall())
    .children(
      DownloadIcon(h, { className: 'size-3.5' }),
      h.span.class('tabular-nums').children(install),
    )
}

interface Pairing {
  readonly code: string | null
  readonly expiresAt: number
  readonly copied: boolean
  readonly busy: boolean
}

function pairStep(h: H, { code, expiresAt, copied, busy }: Pairing) {
  const row = (label: string, control: Content) =>
    h.div
      .key(label)
      .class('flex min-h-8 items-center justify-between gap-3 text-[15px] md:text-[13px]')
      .children(h.span.children(label), control)
  const until = new Date(expiresAt * 1000).toLocaleTimeString([], { timeStyle: 'short' })
  return h.div.class('flex flex-col gap-3').children(
    row(
      '1. Install the extension',
      h.a
        .attrs({ href: '/extension.zip', download: 'blob-1-extension.zip' })
        .class(buttonClass({ variant: 'outline', size: 'sm' }))
        .children(DownloadIcon(h, { className: 'size-3.5' }), 'Download'),
    ),
    row(
      '2. Paste this link into it',
      h.button
        .attrs({ type: 'button' })
        .disabled(code === null)
        .class(buttonClass({ size: 'sm' }))
        .on('click', AddMessage.ClickedCopy())
        .children(
          (copied ? CheckIcon : CopyIcon)(h, { className: 'size-3.5' }),
          copied ? 'Copied' : 'Copy',
        ),
    ),
    code === null
      ? h.div.attrs({ 'aria-hidden': 'true' }).class('h-[42px] rounded-[8px] bg-muted')
      : h.code
          .class(
            'rounded-[8px] bg-muted p-2.5 font-mono text-[13px] [overflow-wrap:anywhere] select-all md:text-xs',
          )
          .children(linkOf(code)),
    h.div.class('flex min-h-8 items-center justify-between gap-3').children(
      h.span
        .class('text-[13px] text-muted-foreground tabular-nums md:text-xs')
        .children(code === null ? '' : `Works once, until ${until}`),
      h.button
        .attrs({ type: 'button' })
        .disabled(busy)
        .class(buttonClass({ variant: 'ghost', size: 'sm' }))
        .on('click', AddMessage.StartedPairing())
        .children('New Link'),
    ),
  )
}

function pickStep(
  h: H,
  found: BridgesStatus['found'],
  state: Readonly<{ off: ReadonlyArray<string>; busy: boolean; own: boolean }>,
) {
  const { off, busy, own } = state
  const another = h.button
    .key('another')
    .attrs({ type: 'button' })
    .disabled(busy)
    .class(cn(buttonClass({ variant: 'ghost' }), 'mr-auto'))
    .on('click', own ? AddMessage.StartedPairing() : AddMessage.StartedSignIn())
    .children(own ? 'Another Browser' : 'Sign In to Another')
  return h.div.class('flex flex-col gap-4').children(
    found.length === 0
      ? EmptyLine(h, own ? 'Open Slack in your browser.' : 'No more workspaces.')
      : h.ul.class('divide-y divide-border/70 rounded-[10px] border border-border').children(
          found.map(({ id, name }) =>
            h.li
              .key(id)
              .class('flex min-h-11 items-center justify-between gap-3 px-4 py-2')
              .children(
                h.span.class('truncate text-[15px] md:text-[13px]').children(name),
                Switch(h, {
                  key: `add-${id}`,
                  props: { checked: !off.includes(id), disabled: busy, ariaLabel: name },
                  onEmit: { CheckedChanged: () => AddMessage.Toggled({ id }) },
                }),
              ),
          ),
        ),
    foot(
      h,
      another,
      mainButton(h, {
        label: 'Add',
        busy: busy || found.every(({ id }) => off.includes(id)),
        message: AddMessage.ClickedAdd(),
      }),
    ),
  )
}

const TITLES = {
  way: 'Add a Slack workspace',
  'sign-in': 'Sign in to Slack',
  pair: 'Use your browser',
  pick: 'Choose workspaces',
} as const

/** Adds a Slack workspace, or with `again` only signs in to those that signed the owner out. */
export const AddWorkspace = Html.component({
  name: 'AddWorkspace',
  props: Schema.Struct({ again: Schema.Boolean }),
  model: Schema.Struct({
    step: Schema.Literals(['way', 'sign-in', 'pair', 'pick']),
    /** Whether it is about the owner's browser, and not the one on the server. */
    own: Schema.Boolean,
    /** How many browsers there were before pairing one. */
    before: Schema.Int,
    code: Schema.NullOr(Schema.String),
    expiresAt: Schema.Finite,
    copied: Schema.Boolean,
    page: Schema.NullOr(Schema.String),
    /** The found ones that are not to be added. */
    off: Schema.Array(Schema.String),
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: AddMessage,
  events: AddEvents,
  queries: {
    bridges: { query: BridgesQuery, args: () => ({}) },
    asks: { query: BrowserAsksQuery, args: () => ({}) },
  },
}).make({
  init: $ => {
    const start = {
      own: false,
      before: 0,
      code: null,
      expiresAt: 0,
      copied: false,
      page: null,
      off: [],
      error: null,
    } as const
    return $.props.again
      ? $.set({ ...start, step: 'sign-in', busy: true }).run(StartSignIn.make())
      : $.set({ ...start, step: 'way', busy: false })
  },
  update: {
    ChoseSignIn: $ => {
      const status = queryValue($.queries.bridges)
      if (status?.found.some(({ own }) => !own)) return $.evolve({ step: 'pick' })
      if (status?.hasBrowser === false) return $.evolve({ step: 'sign-in' })
      return $.evolve({ step: 'sign-in', busy: true, error: null }).run(StartSignIn.make())
    },
    ChoseApp: $ => $.emit(AddEvents.ChoseApp()),
    ChoseBrowser: $ =>
      (queryValue($.queries.bridges)?.browsers.length ?? 0) > 0
        ? $.evolve({ step: 'pick', own: true })
        : $.evolve({ step: 'pair', own: true, before: 0 }).run(StartPairing.make()),
    StartedPairing: $ =>
      $.evolve({
        step: 'pair',
        before: queryValue($.queries.bridges)?.browsers.length ?? 0,
        code: null,
        copied: false,
        busy: true,
        error: null,
      }).run(StartPairing.make()),
    GotCode: ($, { code, expiresAt }) => $.evolve({ code, expiresAt, busy: false }),
    ClickedCopy: $ =>
      $.model.code === null ? $.model : $.run(CopyLink.make({ link: linkOf($.model.code) })),
    Copied: ($, { ok }) =>
      ok ? $.evolve({ copied: true, error: null }) : $.evolve({ error: 'Could not copy' }),
    StartedSignIn: $ => $.evolve({ busy: true, error: null }).run(StartSignIn.make()),
    ClickedInstall: $ => $.evolve({ busy: true, error: null }).run(InstallForSlack.make()),
    Opened: ($, { page }) => $.evolve({ page, busy: false }),
    ClosedPage: $ => {
      const { page } = $.model
      const next = $.evolve({ page: null, step: 'way' })
      return page === null ? next : next.run(ClosePage.make({ page }))
    },
    EndedPage: $ =>
      $.props.again ? $.emit(AddEvents.Closed()) : $.evolve({ page: null, step: 'pick' }),
    Toggled: ($, { id }) =>
      $.evolve({
        off: $.model.off.includes(id)
          ? $.model.off.filter(other => other !== id)
          : [...$.model.off, id],
      }),
    ClickedAdd: $ => {
      const all = queryValue($.queries.bridges)?.found ?? []
      const found = all.filter(({ own }) => own === $.model.own)
      const ids = found.map(({ id }) => id).filter(id => !$.model.off.includes(id))
      return $.evolve({ busy: true, error: null }).run(AddSignedIn.make({ ids }))
    },
    Added: $ => $.emit(AddEvents.Closed()),
    ClickedClose: $ => $.emit(AddEvents.Closed()),
    Finished: $ => ($.props.again ? $.emit(AddEvents.Closed()) : $.evolve({ busy: false })),
    Failed: ($, { error }) => $.evolve({ busy: false, error }),
  },
  view: (h, model) => {
    const status = queryValue(h.queries.bridges)
    const asks = queryValue(h.queries.asks)
    const { page, busy, own } = model
    const isPaired = (status?.browsers.length ?? 0) > model.before
    const step = model.step === 'pair' && isPaired ? 'pick' : model.step
    const found = status?.found.filter(one => one.own === own) ?? []
    const progress = asks === undefined ? null : progressOf(asks.install)
    const error = model.error ?? (asks?.install.stage === 'failed' ? asks.install.error : null)
    const title = TITLES[step]
    const body = () => {
      if (step === 'pick') return pickStep(h, found, model)
      if (step === 'pair') return pairStep(h, model)
      if (step === 'way')
        return h.div
          .class('divide-y divide-border/70 rounded-[10px] border border-border')
          .children(
            way(
              h,
              'Use your browser',
              'Reads while your browser is open. Cannot reply.',
              AddMessage.ChoseBrowser(),
            ),
            way(
              h,
              'Sign in on the server',
              'Reads all the time. Cannot reply.',
              AddMessage.ChoseSignIn(),
            ),
            way(
              h,
              'Install a Slack app',
              'Reads channels. Replies as a bot.',
              AddMessage.ChoseApp(),
            ),
          )
      if (status?.hasBrowser === false)
        return foot(
          h,
          browserStep(
            h,
            progress ?? `Install Browser, ${asks?.size ?? ''}`,
            busy || progress !== null,
          ),
        )
      return foot(
        h,
        mainButton(h, {
          label: busy ? 'Opening…' : 'Sign In',
          busy,
          message: AddMessage.StartedSignIn(),
        }),
      )
    }
    return Dialog(h, {
      props: { open: true },
      onEmit: {
        RequestedOpen: () => undefined,
        // The page lies over the dialog, and its clicks are not meant for it.
        RequestedClose: () => (page === null ? AddMessage.ClickedClose() : undefined),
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
                .attrs({ 'aria-label': title })
                .class(
                  'flex w-[420px] max-w-full flex-col gap-4 rounded-[12px] border border-border bg-card p-4 shadow-[var(--shadow-popover)] outline-none',
                )
                .children(
                  h.div.class('flex items-center justify-between gap-3').children(
                    h.h2.class('truncate text-[15px] font-semibold md:text-[13px]').children(title),
                    h.button
                      .attrs({ type: 'button', 'aria-label': 'Close' })
                      .class(buttonClass({ variant: 'ghost', size: 'icon-sm' }))
                      .on('click', AddMessage.ClickedClose())
                      .children(XIcon(h, { className: 'size-4' })),
                  ),
                  error === null ? null : FieldError(h, error),
                  body(),
                  page === null
                    ? null
                    : PageScreen(h, {
                        key: `page-${page}`,
                        props: {
                          id: page,
                          title,
                          host: 'slack.com',
                          isKept: true,
                          busy: false,
                          error: null,
                        },
                        onEmit: {
                          Ended: () => AddMessage.EndedPage(),
                          Minimized: () => AddMessage.ClosedPage(),
                          Answered: () => AddMessage.ClosedPage(),
                        },
                      }),
                ),
            ),
        ) ?? h.text(''),
    })
  },
})
