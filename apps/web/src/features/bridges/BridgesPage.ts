import { Api } from '@blob-1/client/api'
import {
  type BridgeAccount,
  type BridgesStatus,
  DIRECT_CHANNEL,
  requests,
  type WatchLevel,
} from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Dialog } from 'effect/ui/kit'

import { ChevronDownIcon, ChevronRightIcon, HashIcon, PuzzleIcon } from '~/components/icons'
import {
  EmptyState,
  FieldError,
  Page,
  PageError,
  Section,
  focusRingClassName,
} from '~/components/layout/Page'
import { SettingsSkeleton } from '~/components/layout/Skeleton'
import {
  FOLLOW_LEVEL,
  isLevel,
  levelLabel,
  levelOptions,
  optionListClass,
  optionRow,
  optionSelect,
} from '~/components/MessengerOptions'
import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
import { Switch } from '~/components/ui/Switch'
import { buttonClass, dialogBackdropClass, dialogViewportClass } from '~/components/ui/styles'
import { BridgesQuery, queryErrorMessage, queryValue } from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'

import { PairBrowser } from './PairBrowser'

const Change = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('switch'), account: requests['bridges.switch'].request }),
  Schema.Struct({ kind: Schema.Literal('level'), level: requests['bridges.setLevel'].request }),
  Schema.Struct({ kind: Schema.Literal('remove'), id: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('unpair'), id: Schema.String }),
])

const BridgesMessage = UiSchema.TaggedEnum({
  Changed: { change: Change },
  Done: { error: Schema.NullOr(Schema.String) },
  Toggled: { id: Schema.String },
  StartedPairing: {},
  StoppedPairing: {},
  Retried: {},
})

export class ChangeBridges extends Command.Service<ChangeBridges>()('bridges/Change', {
  args: { change: Change },
  success: BridgesMessage,
  invalidates: () => [BridgesQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const send = (change: typeof Change.Type) => {
        switch (change.kind) {
          case 'switch':
            return api.request('bridges.switch', change.account)
          case 'level':
            return api.request('bridges.setLevel', change.level)
          case 'remove':
            return api.request('bridges.remove', { id: change.id })
          case 'unpair':
            return api.request('bridges.unpair', { id: change.id })
        }
      }
      return ({ change }) =>
        send(change).pipe(
          Effect.match({
            onSuccess: () => BridgesMessage.Done({ error: null }),
            onFailure: err => BridgesMessage.Done({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class RetryBridges extends Command.Service<RetryBridges>()('bridges/Retry', {
  success: BridgesMessage,
  invalidates: () => [BridgesQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(() => Effect.succeed(BridgesMessage.Done({ error: null }))),
  )
}

type H = Html.H<typeof BridgesMessage.Type>

const changed = (change: typeof Change.Type) => BridgesMessage.Changed({ change })

const SERVICES = new Map([['slack', 'Slack']])
const serviceName = (id: string) => SERVICES.get(id) ?? id

const STATUS = {
  live: 'Live',
  'signed-out': 'Signed out',
  'no-tab': 'No open tab',
  silent: 'Hears nothing',
  offline: 'Browser offline',
} as const

const statusLabel = ({ service, on, status }: BridgeAccount) =>
  `${serviceName(service)} · ${on ? STATUS[status] : 'Off'}`

const dotClass = ({ on, status }: BridgeAccount) =>
  on ? (status === 'live' ? 'bg-emerald-500' : 'bg-destructive') : 'bg-muted-foreground/40'

function levelRow(
  h: H,
  account: BridgeAccount,
  row: Readonly<{ id: string; label: string; level: WatchLevel | null; busy: boolean }>,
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

function accountDetails(h: H, account: BridgeAccount, busy: boolean) {
  const levelOf = (id: string) => account.channelLevels.find(entry => entry.id === id)?.level
  return h.div.class('divide-y divide-border/70 border-t border-border bg-muted/40').children(
    optionRow(h, 'You', h.span.class('truncate text-muted-foreground').children(account.me)),
    optionRow(
      h,
      'Messages',
      optionSelect(h, {
        key: `level-${account.id}`,
        label: account.name,
        value: account.level,
        items: levelOptions,
        disabled: busy,
        pick: value =>
          changed({
            kind: 'level',
            level: { id: account.id, channelId: null, level: isLevel(value) ? value : 'store' },
          }),
      }),
    ),
    h.div.children(
      levelRow(h, account, {
        id: DIRECT_CHANNEL,
        label: 'Direct messages',
        level: account.directLevel,
        busy,
      }),
      ...account.channels.map(channel =>
        levelRow(h, account, {
          id: channel.id,
          label: channel.name,
          level: levelOf(channel.id) ?? null,
          busy,
        }),
      ),
    ),
    h.div.class('px-4 py-3').children(
      ConfirmDialog(h, {
        key: `remove-${account.id}`,
        props: {
          title: `Remove ${account.name}?`,
          detail: 'What Blob-1 stored of it stays in Catch Up.',
          confirmLabel: 'Remove',
          triggerLabel: 'Remove Account',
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

function accountItem(
  h: H,
  account: BridgeAccount,
  options: Readonly<{ open: boolean; busy: boolean }>,
) {
  const { open, busy } = options
  return h.li.key(account.id).children(
    h.div.class('flex min-h-14 items-center gap-3 py-2 pr-4 pl-2').children(
      h.button
        .attrs({ type: 'button', 'aria-expanded': open ? 'true' : 'false' })
        .class(
          cn(
            'flex min-w-0 flex-1 items-center gap-2 rounded-[7px] px-2 py-1 text-left',
            focusRingClassName,
          ),
        )
        .on('click', BridgesMessage.Toggled({ id: account.id }))
        .children(
          (open ? ChevronDownIcon : ChevronRightIcon)(h, {
            className: 'size-3.5 shrink-0 text-muted-foreground',
          }),
          nameLines(h, account.name, statusLabel(account), dotClass(account)),
        ),
      Switch(h, {
        key: `on-${account.id}`,
        props: { checked: account.on, disabled: busy, ariaLabel: `Read ${account.name}` },
        onEmit: {
          CheckedChanged: ({ checked }) =>
            changed({ kind: 'switch', account: { id: account.id, on: checked } }),
        },
      }),
    ),
    open ? accountDetails(h, account, busy) : null,
  )
}

function nameLines(h: H, name: string, about: string, dot: string) {
  return h.span
    .class('min-w-0')
    .children(
      h.span.class('block truncate text-[15px] font-medium md:text-[13px]').children(name),
      h.span
        .class('flex items-center gap-1.5 text-xs text-muted-foreground')
        .children(
          h.span.attrs({ 'aria-hidden': 'true' }).class(cn('size-1.5 shrink-0 rounded-full', dot)),
          h.span.class('truncate').children(about),
        ),
    )
}

function browserItem(h: H, browser: BridgesStatus['browsers'][number], busy: boolean) {
  return h.li
    .key(browser.id)
    .class('flex min-h-14 items-center justify-between gap-3 px-4 py-2')
    .children(
      nameLines(
        h,
        browser.name,
        browser.online ? 'Connected' : 'Offline',
        browser.online ? 'bg-emerald-500' : 'bg-muted-foreground/40',
      ),
      ConfirmDialog(h, {
        key: `unpair-${browser.id}`,
        props: {
          title: `Unpair ${browser.name}?`,
          detail: 'Blob-1 hears nothing more from it.',
          confirmLabel: 'Unpair',
          triggerLabel: 'Unpair',
          triggerVariant: 'outline',
          triggerSize: 'sm',
          icon: 'none',
          disabled: busy,
        },
        onEmit: { Confirmed: () => changed({ kind: 'unpair', id: browser.id }) },
      }),
    )
}

const openSlack = (h: H) =>
  h.a
    .attrs({ href: 'https://app.slack.com/client', target: '_blank', rel: 'noreferrer' })
    .class(buttonClass({ size: 'xs' }))
    .children('Open Slack')

function pairDialog(h: H, open: boolean) {
  return Dialog(h, {
    props: { open },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => BridgesMessage.StoppedPairing(),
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
              .attrs({ 'aria-label': 'Pair a browser' })
              .class('w-[460px] max-w-full outline-none')
              .children(
                PairBrowser(h, {
                  key: 'pair',
                  props: {},
                  onEmit: { Closed: () => BridgesMessage.StoppedPairing() },
                }),
              ),
          ),
      ) ?? h.text(''),
  })
}

export const BridgesPage = Html.component({
  name: 'BridgesPage',
  model: Schema.Struct({
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    open: Schema.NullOr(Schema.String),
    pairing: Schema.Boolean,
  }),
  message: BridgesMessage,
  queries: { bridges: { query: BridgesQuery, args: () => ({}) } },
}).make({
  init: () => ({ busy: false, error: null, open: null, pairing: false }),
  update: {
    Changed: ($, { change }) =>
      $.evolve({ busy: true, error: null }).run(ChangeBridges.make({ change })),
    Done: ($, { error }) => $.evolve({ busy: false, error }),
    Toggled: ($, { id }) => $.evolve({ open: $.model.open === id ? null : id }),
    StartedPairing: $ => $.evolve({ pairing: true }),
    StoppedPairing: $ => $.evolve({ pairing: false }),
    Retried: $ => $.evolve({ busy: true, error: null }).run(RetryBridges.make()),
  },
  view: (h, model) => {
    const result = h.queries.bridges
    const status = queryValue(result)
    if (status === undefined) {
      if (!AsyncResult.isFailure(result)) return Page(h, { title: 'Bridges' }, SettingsSkeleton(h))
      const message = queryErrorMessage(result, 'Failed to load bridges')
      return Page(h, { title: 'Bridges' }, PageError(h, message, BridgesMessage.Retried()))
    }
    const { busy, pairing } = model
    const pair = h.button
      .attrs({ type: 'button' })
      .class(buttonClass({ size: 'xs' }))
      .on('click', BridgesMessage.StartedPairing())
      .children('Pair a Browser')
    const isEmpty = status.browsers.length === 0 && status.accounts.length === 0
    return Page(
      h,
      { title: 'Bridges' },
      h.div
        .class('contents')
        .children(
          model.error === null ? null : h.div.class('mb-4').children(FieldError(h, model.error)),
          pairDialog(h, pairing),
          isEmpty
            ? EmptyState(h, { icon: PuzzleIcon, text: 'No browsers yet', action: pair })
            : Section(
                h,
                'Accounts',
                status.accounts.length === 0
                  ? EmptyState(h, { icon: HashIcon, text: 'No accounts yet', action: openSlack(h) })
                  : h.ul
                      .class(optionListClass)
                      .children(
                        status.accounts.map(account =>
                          accountItem(h, account, { open: model.open === account.id, busy }),
                        ),
                      ),
              ),
          isEmpty
            ? null
            : Section(
                h,
                'Browsers',
                h.ul
                  .class(optionListClass)
                  .children(status.browsers.map(browser => browserItem(h, browser, busy))),
                { action: pair },
              ),
        ),
    )
  },
})
