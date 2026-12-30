import { Api, type ApiError } from '@blob-1/client/api'
import { BridgeAccount, DIRECT_CHANNEL, requests, type WatchLevel } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ChevronDownIcon, ChevronRightIcon } from '~/components/icons'
import { FieldError, focusRingClassName } from '~/components/layout/Page'
import {
  FOLLOW_LEVEL,
  isLevel,
  levelLabel,
  levelOptions,
  optionSelect,
} from '~/components/MessengerOptions'
import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
import { buttonClass } from '~/components/ui/styles'
import { PageScreen } from '~/features/browser/PageScreen'
import { BridgesQuery } from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'

const Change = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('level'), level: requests['bridges.setLevel'].request }),
  Schema.Struct({ kind: Schema.Literals(['open', 'reload', 'remove']), id: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('close'), page: Schema.String }),
])

const WorkspaceMessage = UiSchema.TaggedEnum({
  Changed: { change: Change },
  Done: { page: Schema.NullOr(Schema.String), error: Schema.NullOr(Schema.String) },
  EndedPage: {},
  Toggled: {},
  ClickedSignIn: {},
})

export const SignedInEvents = UiSchema.TaggedEnum({ Toggled: {}, SignIn: {} })

export class ChangeSignedIn extends Command.Service<ChangeSignedIn>()('slack/ChangeSignedIn', {
  args: { change: Change },
  success: WorkspaceMessage,
  invalidates: () => [BridgesQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      /** Gives the page to show, if any. */
      const send = (change: typeof Change.Type): Effect.Effect<string | null, ApiError> => {
        switch (change.kind) {
          case 'open':
            return api
              .request('bridges.open', { id: change.id })
              .pipe(Effect.map(({ page }) => page))
          case 'level':
            return api.request('bridges.setLevel', change.level).pipe(Effect.as(null))
          case 'reload':
            return api.request('bridges.reload', { id: change.id }).pipe(Effect.as(null))
          case 'remove':
            return api.request('bridges.remove', { id: change.id }).pipe(Effect.as(null))
          case 'close':
            // It may have ended by itself.
            return api
              .request('browser.answer', { id: change.page, yes: true })
              .pipe(Effect.ignore, Effect.as(null))
        }
      }
      return ({ change }) =>
        send(change).pipe(
          Effect.match({
            onSuccess: page => WorkspaceMessage.Done({ page, error: null }),
            onFailure: err => WorkspaceMessage.Done({ page: null, error: formatApiError(err) }),
          }),
        )
    }),
  )
}

type H = Html.H<typeof WorkspaceMessage.Type>

const changed = (change: typeof Change.Type) => WorkspaceMessage.Changed({ change })

const DOTS = {
  live: 'bg-ok',
  connecting: 'bg-ring',
  closed: 'bg-ring',
  'signed-out': 'bg-destructive',
} satisfies Record<BridgeAccount['status'], string>

function statusLabel({ status, browser, me }: BridgeAccount) {
  switch (status) {
    case 'live':
      return browser === null ? `Signed in as ${me}` : `${browser} · ${me}`
    case 'connecting':
      return 'Reconnecting…'
    case 'closed':
      return `Slack is closed in ${browser}`
    case 'signed-out':
      return browser === null ? 'Signed out' : `Signed out in ${browser}`
  }
}

function levelRow(
  h: H,
  account: BridgeAccount,
  row: Readonly<{ id: string; label: string; level: WatchLevel | null | undefined; busy: boolean }>,
) {
  return h.div
    .key(row.id)
    .class('flex min-h-11 items-center justify-between gap-3 py-1.5 pr-4 pl-7 md:pl-10')
    .children(
      h.span.class('min-w-0 truncate text-[14px] md:text-[13px]').children(row.label),
      optionSelect(h, {
        key: `level-${row.id}`,
        label: row.label,
        value: row.level ?? FOLLOW_LEVEL,
        items: [
          { value: FOLLOW_LEVEL, label: `Default (${levelLabel(account.level)})` },
          ...levelOptions,
        ],
        disabled: row.busy,
        pick: value =>
          changed({
            kind: 'level',
            level: { id: account.id, channelId: row.id, level: isLevel(value) ? value : null },
          }),
      }),
    )
}

function details(h: H, account: BridgeAccount, busy: boolean) {
  const action = (label: string, kind: 'open' | 'reload') =>
    h.button
      .key(kind)
      .attrs({ type: 'button' })
      .disabled(busy)
      .class(buttonClass({ variant: 'outline', size: 'sm' }))
      .on('click', changed({ kind, id: account.id }))
      .children(label)
  // Only the page on the server is Blob-1's to open.
  const isHere = account.browser === null && account.status !== 'signed-out'
  return h.div.class('divide-y divide-border/70 border-t border-border bg-muted/40').children(
    h.div.children(
      levelRow(h, account, {
        id: DIRECT_CHANNEL,
        label: 'Direct messages',
        level: account.directLevel,
        busy,
      }),
      ...account.channels.map(({ id, name }) =>
        levelRow(h, account, {
          id,
          label: name,
          level: account.channelLevels.find(entry => entry.id === id)?.level,
          busy,
        }),
      ),
    ),
    h.div.class('flex flex-wrap items-center gap-2 px-4 py-3').children(
      isHere ? action('Open', 'open') : null,
      isHere ? action('Reload', 'reload') : null,
      ConfirmDialog(h, {
        key: `remove-${account.id}`,
        props: {
          title: `Remove ${account.name}?`,
          detail: 'Blob-1 no longer reads it. What it stored stays in Catch Up.',
          confirmLabel: 'Remove',
          triggerLabel: 'Remove Workspace',
          triggerVariant: 'outline',
          triggerSize: 'sm',
          icon: 'none',
          disabled: busy,
        },
        onEmit: { Confirmed: () => changed({ kind: 'remove', id: account.id }) },
      }),
    ),
  )
}

/** A workspace that Blob-1 reads signed in as the owner, in the list with those that have an app. */
export const SignedInWorkspace = Html.component({
  name: 'SignedInWorkspace',
  props: Schema.Struct({ account: BridgeAccount, open: Schema.Boolean }),
  model: Schema.Struct({
    page: Schema.NullOr(Schema.String),
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: WorkspaceMessage,
  events: SignedInEvents,
}).make({
  init: () => ({ page: null, busy: false, error: null }),
  update: {
    Changed: ($, { change }) =>
      $.evolve({ busy: true, error: null }).run(ChangeSignedIn.make({ change })),
    Done: ($, { page, error }) => $.evolve({ busy: false, page, error }),
    EndedPage: $ => $.evolve({ page: null }),
    Toggled: $ => $.emit(SignedInEvents.Toggled()),
    ClickedSignIn: $ => $.emit(SignedInEvents.SignIn()),
  },
  view: (h, { page, busy, error }) => {
    const { account, open } = h.props
    return h.li.children(
      h.div.class('flex min-h-14 items-center gap-3 py-2 pr-4 pl-2').children(
        h.button
          .attrs({ type: 'button', 'aria-expanded': open ? 'true' : 'false' })
          .class(
            cn(
              'flex min-w-0 flex-1 items-center gap-2 rounded-[7px] px-2 py-1 text-left',
              focusRingClassName,
            ),
          )
          .on('click', WorkspaceMessage.Toggled())
          .children(
            (open ? ChevronDownIcon : ChevronRightIcon)(h, {
              className: 'size-3.5 shrink-0 text-muted-foreground',
            }),
            h.span
              .class('min-w-0')
              .children(
                h.span
                  .class('block truncate text-[15px] font-medium md:text-[13px]')
                  .children(account.name),
                h.span
                  .class('flex items-center gap-1.5 text-[14px] text-muted-foreground md:text-xs')
                  .children(
                    h.span
                      .attrs({ 'aria-hidden': 'true' })
                      .class(cn('size-1.5 shrink-0 rounded-full', DOTS[account.status])),
                    h.span.class('truncate').children(statusLabel(account)),
                  ),
              ),
          ),
        account.browser === null && account.status === 'signed-out'
          ? h.button
              .attrs({ type: 'button' })
              .class(buttonClass({ size: 'sm' }))
              .on('click', WorkspaceMessage.ClickedSignIn())
              .children('Sign In')
          : optionSelect(h, {
              key: `level-${account.id}`,
              label: account.name,
              value: account.level,
              items: levelOptions,
              disabled: busy,
              pick: value =>
                changed({
                  kind: 'level',
                  level: {
                    id: account.id,
                    channelId: null,
                    level: isLevel(value) ? value : 'store',
                  },
                }),
            }),
      ),
      error === null ? null : h.div.class('px-4 pb-3').children(FieldError(h, error)),
      open ? details(h, account, busy) : null,
      page === null
        ? null
        : PageScreen(h, {
            key: `page-${page}`,
            props: {
              id: page,
              title: account.name,
              host: 'app.slack.com',
              isKept: true,
              busy: false,
              error: null,
            },
            onEmit: {
              Ended: () => WorkspaceMessage.EndedPage(),
              Minimized: () => changed({ kind: 'close', page }),
              Answered: () => changed({ kind: 'close', page }),
            },
          }),
    )
  },
})
