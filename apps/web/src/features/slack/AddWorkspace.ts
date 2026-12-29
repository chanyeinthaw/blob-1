import { Api } from '@blob-1/client/api'
import type { BridgesStatus } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { Command, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Dialog } from 'effect/ui/kit'

import { ChevronRightIcon, DownloadIcon, XIcon } from '~/components/icons'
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

function pickStep(
  h: H,
  found: BridgesStatus['found'],
  state: Readonly<{ off: ReadonlyArray<string>; busy: boolean }>,
) {
  const { off, busy } = state
  const another = h.button
    .key('another')
    .attrs({ type: 'button' })
    .disabled(busy)
    .class(cn(buttonClass({ variant: 'ghost' }), 'mr-auto'))
    .on('click', AddMessage.StartedSignIn())
    .children('Sign In to Another')
  return h.div.class('flex flex-col gap-4').children(
    found.length === 0
      ? EmptyLine(h, 'No more workspaces.')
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

/** Adds a Slack workspace, or with `again` only signs in to those that signed the owner out. */
export const AddWorkspace = Html.component({
  name: 'AddWorkspace',
  props: Schema.Struct({ again: Schema.Boolean }),
  model: Schema.Struct({
    step: Schema.Literals(['way', 'sign-in', 'pick']),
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
    const start = { page: null, off: [], error: null } as const
    return $.props.again
      ? $.set({ ...start, step: 'sign-in', busy: true }).run(StartSignIn.make())
      : $.set({ ...start, step: 'way', busy: false })
  },
  update: {
    ChoseSignIn: $ => {
      const status = queryValue($.queries.bridges)
      if ((status?.found.length ?? 0) > 0) return $.evolve({ step: 'pick' })
      if (status?.hasBrowser === false) return $.evolve({ step: 'sign-in' })
      return $.evolve({ step: 'sign-in', busy: true, error: null }).run(StartSignIn.make())
    },
    ChoseApp: $ => $.emit(AddEvents.ChoseApp()),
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
      const found = queryValue($.queries.bridges)?.found ?? []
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
    const { step, page, busy } = model
    const progress = asks === undefined ? null : progressOf(asks.install)
    const error = model.error ?? (asks?.install.stage === 'failed' ? asks.install.error : null)
    const title =
      step === 'way'
        ? 'Add a Slack workspace'
        : step === 'pick'
          ? 'Choose workspaces'
          : 'Sign in to Slack'
    const body = () => {
      if (step === 'pick') return pickStep(h, status?.found ?? [], model)
      if (step === 'way')
        return h.div
          .class('divide-y divide-border/70 rounded-[10px] border border-border')
          .children(
            way(h, 'Sign in', 'Reads everything you can. Cannot reply.', AddMessage.ChoseSignIn()),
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
