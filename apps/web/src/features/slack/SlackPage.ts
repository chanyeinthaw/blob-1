import { Api, type ApiError } from '@blob-1/client/api'
import {
  type BridgesStatus,
  type RequestPayload,
  SlackApp,
  type SlackStatus,
  type SlackWorkspace,
  requests,
} from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { lineIcon } from '~/components/Icon'
import { ChevronDownIcon, ChevronRightIcon } from '~/components/icons'
import {
  EmptyState,
  EmptyLine,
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
  optionSwitch,
  repliesSection,
} from '~/components/MessengerOptions'
import { Picker, type PickerOption } from '~/components/Picker'
import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
import { TipButton } from '~/components/ui/TipButton'
import { buttonClass, inputClass } from '~/components/ui/styles'
import { BridgesQuery, SlackQuery, queryErrorMessage, queryValue } from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'

import { AddWorkspace } from './AddWorkspace'
import { SignedInWorkspace } from './SignedInWorkspace'

const COPY_OFF = 'off'

const Change = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('options'), options: requests['slack.set'].request }),
  Schema.Struct({
    kind: Schema.Literal('workspace'),
    workspace: requests['slack.setWorkspace'].request,
  }),
  Schema.Struct({ kind: Schema.Literal('level'), level: requests['slack.setLevel'].request }),
  Schema.Struct({ kind: Schema.Literal('remove'), id: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('connect'), app: requests['slack.connect'].request }),
])

/** The boxes of the Add Workspace card. */
const Field = Schema.Literals(['botToken', 'userToken', 'secret'])
type Field = typeof Field.Type

const SlackMessage = UiSchema.TaggedEnum({
  RefreshRequested: {},
  Changed: { change: Change },
  Done: { error: Schema.NullOr(Schema.String), added: Schema.Boolean },
  AskedHow: { signIn: Schema.Boolean },
  ClosedHow: {},
  StartedAdding: { asOwner: Schema.Boolean },
  Prepared: { app: SlackApp },
  StoppedAdding: {},
  Typed: { field: Field, value: Schema.String },
  Submitted: {},
  ShowedRequest: {},
  Copied: {},
  ToggledWorkspace: { id: Schema.String },
})

export class ChangeSlack extends Command.Service<ChangeSlack>()('slack/Change', {
  args: { change: Change },
  success: SlackMessage,
  invalidates: () => [SlackQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const send = (change: typeof Change.Type): Effect.Effect<unknown, ApiError> => {
        switch (change.kind) {
          case 'options':
            return api.request('slack.set', change.options)
          case 'workspace':
            return api.request('slack.setWorkspace', change.workspace)
          case 'level':
            return api.request('slack.setLevel', change.level)
          case 'remove':
            return api.request('slack.remove', { id: change.id })
          case 'connect':
            return api.request('slack.connect', change.app)
        }
      }
      return ({ change }) =>
        send(change).pipe(
          Effect.match({
            onSuccess: () => SlackMessage.Done({ error: null, added: change.kind === 'connect' }),
            onFailure: err => SlackMessage.Done({ error: formatApiError(err), added: false }),
          }),
        )
    }),
  )
}

/** Reads people and channels again. */
export class RefreshSlack extends Command.Service<RefreshSlack>()('slack/Refresh', {
  success: SlackMessage,
  invalidates: () => [SlackQuery, BridgesQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return () =>
        api.request('slack.status', { refresh: true }).pipe(
          Effect.match({
            onSuccess: () => SlackMessage.Done({ error: null, added: false }),
            onFailure: err => SlackMessage.Done({ error: formatApiError(err), added: false }),
          }),
        )
    }),
  )
}

export class PrepareSlack extends Command.Service<PrepareSlack>()('slack/Prepare', {
  args: { asOwner: Schema.Boolean },
  success: SlackMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ asOwner }) =>
        api.request('slack.prepare', { asOwner }).pipe(
          Effect.match({
            onSuccess: app => SlackMessage.Prepared({ app }),
            onFailure: err => SlackMessage.Done({ error: formatApiError(err), added: false }),
          }),
        )
    }),
  )
}

export class CopySlackRequest extends Command.Service<CopySlackRequest>()('slack/CopyRequest', {
  args: { text: Schema.String },
  success: SlackMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ text }: { readonly text: string }) =>
      Effect.promise(() => navigator.clipboard.writeText(text)).pipe(
        Effect.as(SlackMessage.Copied()),
      ),
    ),
  )
}

type H = Html.H<typeof SlackMessage.Type>

const changed = (change: typeof Change.Type) => SlackMessage.Changed({ change })
const setOptions = (options: RequestPayload<'slack.set'>) => changed({ kind: 'options', options })
const setWorkspace = (workspace: RequestPayload<'slack.setWorkspace'>) =>
  changed({ kind: 'workspace', workspace })

const Adding = Schema.Struct({
  asOwner: Schema.Boolean,
  app: Schema.NullOr(SlackApp),
  botToken: Schema.String,
  userToken: Schema.String,
  secret: Schema.String,
  asksAdmin: Schema.Boolean,
  copied: Schema.Boolean,
})
type Adding = typeof Adding.Type

function step(
  h: H,
  number: number,
  title: string,
  ...children: ReadonlyArray<View.Content<typeof SlackMessage.Type> | null>
) {
  return h.li
    .class('flex gap-3')
    .children(
      h.span
        .attrs({ 'aria-hidden': 'true' })
        .class(
          'grid size-6 shrink-0 place-items-center rounded-full bg-primary text-xs font-semibold text-primary-foreground',
        )
        .children(String(number)),
      h.div
        .class('flex min-w-0 flex-1 flex-col gap-2')
        .children(
          h.p.class('pt-0.5 text-[15px] font-medium md:text-[13px]').children(title),
          ...children,
        ),
    )
}

function readingChoice(h: H, adding: Adding, asOwner: boolean, title: string, note: string) {
  const active = adding.asOwner === asOwner
  return h.button
    .attrs({ type: 'button', role: 'radio', 'aria-checked': active ? 'true' : 'false' })
    .class(
      cn(
        'rounded-[10px] border px-3.5 py-2.5 text-left',
        focusRingClassName,
        active ? 'border-primary bg-primary/6' : 'border-border bg-card hover:bg-accent',
      ),
    )
    .on('click', SlackMessage.StartedAdding({ asOwner }))
    .children(
      h.span.class('block text-[15px] font-medium md:text-[13px]').children(title),
      h.span.class('mt-0.5 block text-xs leading-relaxed text-muted-foreground').children(note),
    )
}

function tokenBox(
  h: H,
  adding: Adding,
  options: { readonly field: Field; readonly label: string; readonly start: string },
) {
  return h.label.class('block').children(
    h.span.class('mb-1 block text-[14px] text-muted-foreground md:text-xs').children(options.label),
    h.input
      .attrs({ type: 'password', autocomplete: 'off', placeholder: options.start })
      .value(adding[options.field])
      .class(cn(inputClass(), 'w-full'))
      .on('input', ({ value }) => SlackMessage.Typed({ field: options.field, value })),
  )
}

function adminRequest(h: H, adding: Adding, request: string) {
  if (!adding.asksAdmin)
    return h.button
      .attrs({ type: 'button' })
      .class(cn('self-start text-xs text-primary hover:underline', focusRingClassName))
      .on('click', SlackMessage.ShowedRequest())
      .children('I can’t install apps here')
  return h.div.class('flex flex-col items-start gap-2').children(
    h.p
      .class('text-[14px] text-muted-foreground md:text-xs')
      .children('Send this to a workspace admin:'),
    h.textarea
      .attrs({ rows: '7', readonly: 'readonly', 'aria-label': 'Message for an admin' })
      .value(request)
      .class(cn(inputClass(), 'h-auto w-full resize-y py-2 text-xs leading-relaxed')),
    h.button
      .attrs({ type: 'button' })
      .class(buttonClass({ variant: 'outline', size: 'sm' }))
      .on('click', SlackMessage.Copied())
      .children(adding.copied ? 'Copied' : 'Copy Message'),
  )
}

function addingCard(h: H, adding: Adding, busy: boolean) {
  const { app } = adding
  const isReady =
    adding.botToken.trim() !== '' &&
    adding.secret.trim() !== '' &&
    (!adding.asOwner || adding.userToken.trim() !== '')
  return h.form
    .class(cn(optionListClass, 'divide-y-0 p-5'))
    .on('submit', SlackMessage.Submitted())
    .children(
      h.ol.class('flex flex-col gap-6').children(
        step(
          h,
          1,
          'What should Blob-1 read?',
          h.div
            .attrs({ role: 'radiogroup', 'aria-label': 'What should Blob-1 read?' })
            .class('flex flex-col gap-2')
            .children(
              readingChoice(
                h,
                adding,
                true,
                'The channels I am in',
                'It reads as you, without inviting the bot. Replies come from the bot. Direct messages between people are left out.',
              ),
              readingChoice(
                h,
                adding,
                false,
                'Only channels it is invited to',
                'You invite the bot to each channel.',
              ),
            ),
        ),
        step(
          h,
          2,
          'Create the app in Slack, then install it',
          app === null
            ? null
            : h.a
                .attrs({ href: app.url, target: '_blank', rel: 'noreferrer' })
                .class(buttonClass({ size: 'sm' }))
                .children('Open Slack'),
          app === null ? null : adminRequest(h, adding, app.request),
        ),
        step(
          h,
          3,
          'Paste what the app’s pages show',
          tokenBox(h, adding, {
            field: 'botToken',
            label: 'OAuth & Permissions → Bot User OAuth Token',
            start: 'xoxb-…',
          }),
          adding.asOwner
            ? tokenBox(h, adding, {
                field: 'userToken',
                label: 'OAuth & Permissions → User OAuth Token',
                start: 'xoxp-…',
              })
            : null,
          app?.mode === 'webhook'
            ? tokenBox(h, adding, {
                field: 'secret',
                label: 'Basic Information → Signing Secret',
                start: '',
              })
            : tokenBox(h, adding, {
                field: 'secret',
                label:
                  'Basic Information → App-Level Tokens → Generate, with the scope connections:write',
                start: 'xapp-…',
              }),
        ),
      ),
      h.div.class('mt-5 flex justify-end gap-2').children(
        h.button
          .attrs({ type: 'button' })
          .class(buttonClass({ variant: 'ghost' }))
          .on('click', SlackMessage.StoppedAdding())
          .children('Cancel'),
        h.button
          .attrs({ type: 'submit' })
          .disabled(busy || !isReady || app === null)
          .class(buttonClass())
          .children(busy ? 'Connecting…' : 'Connect'),
      ),
    )
}

const DOT_CLASS = {
  online: 'bg-ok',
  connecting: 'bg-ring',
  error: 'bg-destructive',
} satisfies Record<SlackWorkspace['connection'], string>

function connectionLabel(workspace: SlackWorkspace): string {
  if (workspace.connection === 'error') return workspace.error ?? 'Connection error'
  if (workspace.connection === 'connecting') return 'Connecting…'
  return workspace.mode === 'webhook' ? 'Connected · webhook' : 'Connected · socket'
}

function peopleOptions(workspace: SlackWorkspace): ReadonlyArray<PickerOption> {
  return workspace.people
    .filter(person => !person.bot)
    .map(person => ({ value: person.id, label: person.name, hint: `@${person.username}` }))
}

function accountRow(h: H, workspace: SlackWorkspace, busy: boolean) {
  const nameOf = (id: string) => workspace.people.find(person => person.id === id)?.name ?? id
  if (workspace.readsAsOwner)
    return optionRow(
      h,
      'You',
      h.span
        .class('truncate text-[14px] text-muted-foreground md:text-[13px]')
        .children(workspace.ownerUserId === null ? '' : nameOf(workspace.ownerUserId)),
    )
  return optionRow(
    h,
    'You',
    h.div.class('w-[240px] max-w-[56%] shrink-0 md:max-w-none').children(
      Picker(h, {
        key: `owner-${workspace.id}`,
        props: {
          items: peopleOptions(workspace),
          value: workspace.ownerUserId,
          placeholder: 'Choose your account',
          ariaLabel: 'Your Slack account',
          disabled: busy,
          limit: 50,
        },
        onEmit: {
          Changed: ({ value }) => setWorkspace({ id: workspace.id, ownerUserId: value ?? '' }),
        },
      }),
    ),
  )
}

function copyRow(h: H, workspace: SlackWorkspace, busy: boolean) {
  const items: Array<PickerOption> = [{ value: COPY_OFF, label: 'Off' }]
  if (workspace.ownerUserId !== null) items.push({ value: 'dm', label: 'Direct message to you' })
  for (const channel of workspace.channels)
    items.push({ value: channel.id, label: `#${channel.name}` })
  return optionRow(
    h,
    'Copy notifications to',
    h.div.class('w-[240px] max-w-[56%] shrink-0 md:max-w-none').children(
      Picker(h, {
        key: `copy-${workspace.id}`,
        props: {
          items,
          value: workspace.copyTo ?? COPY_OFF,
          placeholder: 'Search channels',
          ariaLabel: 'Copy notifications to',
          disabled: busy,
        },
        onEmit: {
          Changed: ({ value }) =>
            setWorkspace({
              id: workspace.id,
              copyTo: value === null || value === COPY_OFF ? '' : value,
            }),
        },
      }),
    ),
  )
}

function allowedRows(h: H, workspace: SlackWorkspace, busy: boolean) {
  const { allowedUserIds, id } = workspace
  const nameOf = (user: string) => workspace.people.find(person => person.id === user)?.name ?? user
  return h.div.class('px-4 py-3').children(
    h.p.class('mb-2 text-[15px] md:text-[13px]').children('Allowed people'),
    allowedUserIds.length === 0 ? EmptyLine(h, 'Only you.') : null,
    h.ul.children(
      allowedUserIds.map(user =>
        h.li
          .key(user)
          .class('flex min-h-9 items-center justify-between gap-3')
          .children(
            h.span.class('truncate text-[14px] md:text-[13px]').children(nameOf(user)),
            h.button
              .attrs({ type: 'button', 'aria-label': `Remove ${nameOf(user)}` })
              .disabled(busy)
              .class(buttonClass({ variant: 'ghost', size: 'xs' }))
              .on(
                'click',
                setWorkspace({
                  id,
                  allowedUserIds: allowedUserIds.filter(other => other !== user),
                }),
              )
              .children('Remove'),
          ),
      ),
    ),
    Picker(h, {
      key: `allow-${id}-${allowedUserIds.length}`,
      props: {
        items: peopleOptions(workspace).filter(
          option =>
            option.value !== workspace.ownerUserId && !allowedUserIds.includes(option.value),
        ),
        value: null,
        placeholder: 'Add someone',
        ariaLabel: 'Add an allowed person',
        disabled: busy,
        limit: 50,
      },
      onEmit: {
        Changed: ({ value }) =>
          value === null
            ? undefined
            : setWorkspace({ id, allowedUserIds: [...allowedUserIds, value] }),
      },
    }),
  )
}

function channelRows(h: H, workspace: SlackWorkspace, busy: boolean) {
  return workspace.channels.map(channel =>
    h.div
      .key(channel.id)
      .class('flex min-h-11 items-center justify-between gap-3 py-1.5 pr-4 pl-7 md:pl-10')
      .children(
        h.span.class('min-w-0 truncate text-[14px] md:text-[13px]').children(`#${channel.name}`),
        optionSelect(h, {
          key: `channel-${channel.id}`,
          label: channel.name,
          value:
            workspace.channelLevels.find(entry => entry.id === channel.id)?.level ?? FOLLOW_LEVEL,
          items: [
            { value: FOLLOW_LEVEL, label: `Default (${levelLabel(workspace.level)})` },
            ...levelOptions,
          ],
          disabled: busy,
          pick: value =>
            changed({
              kind: 'level',
              level: {
                id: workspace.id,
                channelId: channel.id,
                level: isLevel(value) ? value : null,
              },
            }),
        }),
      ),
  )
}

function workspaceItem(
  h: H,
  workspace: SlackWorkspace,
  options: { readonly open: boolean; readonly busy: boolean },
) {
  const { open, busy } = options
  return h.li.key(workspace.id).children(
    h.div.class('flex min-h-14 items-center gap-3 py-2 pr-4 pl-2').children(
      h.button
        .attrs({ type: 'button', 'aria-expanded': open ? 'true' : 'false' })
        .class(
          cn(
            'flex min-w-0 flex-1 items-center gap-2 rounded-[7px] px-2 py-1 text-left',
            focusRingClassName,
          ),
        )
        .on('click', SlackMessage.ToggledWorkspace({ id: workspace.id }))
        .children(
          (open ? ChevronDownIcon : ChevronRightIcon)(h, {
            className: 'size-3.5 shrink-0 text-muted-foreground',
          }),
          h.span
            .class('min-w-0')
            .children(
              h.span
                .class('block truncate text-[15px] font-medium md:text-[13px]')
                .children(workspace.name),
              h.span
                .class('flex items-center gap-1.5 text-[14px] text-muted-foreground md:text-xs')
                .children(
                  h.span
                    .attrs({ 'aria-hidden': 'true' })
                    .class(cn('size-1.5 shrink-0 rounded-full', DOT_CLASS[workspace.connection])),
                  h.span.class('truncate').children(connectionLabel(workspace)),
                ),
            ),
        ),
      optionSelect(h, {
        key: `level-${workspace.id}`,
        label: workspace.name,
        value: workspace.level,
        items: levelOptions,
        disabled: busy,
        pick: value => setWorkspace({ id: workspace.id, level: isLevel(value) ? value : 'store' }),
      }),
    ),
    open
      ? h.div.class('divide-y divide-border/70 border-t border-border bg-muted/40').children(
          accountRow(h, workspace, busy),
          optionSwitch(h, {
            label: 'Bot replies',
            checked: workspace.replies,
            disabled: busy,
            change: replies => setWorkspace({ id: workspace.id, replies }),
          }),
          copyRow(h, workspace, busy),
          workspace.replies ? allowedRows(h, workspace, busy) : null,
          h.div.children(channelRows(h, workspace, busy)),
          h.div.class('px-4 py-3').children(
            ConfirmDialog(h, {
              key: `remove-${workspace.id}`,
              props: {
                title: `Remove ${workspace.name}?`,
                detail: 'Blob-1 leaves this workspace. What it stored stays in Catch Up.',
                confirmLabel: 'Remove',
                triggerLabel: 'Remove Workspace',
                triggerVariant: 'outline',
                triggerSize: 'sm',
                icon: 'none',
                disabled: busy,
              },
              onEmit: { Confirmed: () => changed({ kind: 'remove', id: workspace.id }) },
            }),
          ),
        )
      : null,
  )
}

function workspacesSection(
  h: H,
  status: SlackStatus,
  accounts: BridgesStatus['accounts'],
  model: {
    readonly busy: boolean
    readonly adding: Adding | null
    readonly openWorkspace: string | null
  },
) {
  const { adding, busy } = model
  const isEmpty = status.workspaces.length + accounts.length === 0
  const add = h.button
    .attrs({ type: 'button' })
    .class(buttonClass({ size: 'xs' }))
    .on('click', SlackMessage.AskedHow({ signIn: false }))
    .children('Add Workspace')
  return Section(
    h,
    'Workspaces',
    h.div.children(
      adding === null ? null : addingCard(h, adding, busy),
      isEmpty
        ? adding === null
          ? EmptyState(h, { icon: lineIcon('slack'), text: 'No workspaces yet', action: add })
          : null
        : h.ul.class(optionListClass).children(
            ...accounts.map(account =>
              SignedInWorkspace(h, {
                key: account.id,
                props: { account, open: model.openWorkspace === account.id },
                onEmit: {
                  Toggled: () => SlackMessage.ToggledWorkspace({ id: account.id }),
                  SignIn: () => SlackMessage.AskedHow({ signIn: true }),
                },
              }),
            ),
            ...status.workspaces.map(workspace =>
              workspaceItem(h, workspace, {
                open: model.openWorkspace === workspace.id,
                busy,
              }),
            ),
          ),
    ),
    {
      action: adding === null && !isEmpty ? add : undefined,
    },
  )
}

const loadProblem = <A>(result: AsyncResult.AsyncResult<A, ApiError>) =>
  AsyncResult.isFailure(result) ? queryErrorMessage(result, 'Failed to load Slack') : null

export const SlackPage = Html.component({
  name: 'SlackPage',
  model: Schema.Struct({
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    adding: Schema.NullOr(Adding),
    openWorkspace: Schema.NullOr(Schema.String),
    /** The dialog that asks how to connect, or signs in again. */
    asking: Schema.NullOr(Schema.Literals(['how', 'sign-in'])),
  }),
  message: SlackMessage,
  queries: {
    slack: { query: SlackQuery, args: () => ({}) },
    bridges: { query: BridgesQuery, args: () => ({}) },
  },
}).make({
  init: () => ({ busy: false, error: null, adding: null, openWorkspace: null, asking: null }),
  update: {
    RefreshRequested: $ => $.evolve({ busy: true, error: null }).run(RefreshSlack.make()),
    Changed: ($, { change }) =>
      $.evolve({ busy: true, error: null }).run(ChangeSlack.make({ change })),
    Done: ($, { error, added }) =>
      $.evolve({ busy: false, error, adding: added ? null : $.model.adding }),
    AskedHow: ($, { signIn }) => $.evolve({ asking: signIn ? 'sign-in' : 'how', error: null }),
    ClosedHow: $ => $.evolve({ asking: null }),
    StartedAdding: ($, { asOwner }) => {
      const typed = $.model.adding ?? { botToken: '', userToken: '', secret: '', asksAdmin: false }
      return $.evolve({
        asking: null,
        error: null,
        adding: { ...typed, asOwner, app: null, copied: false },
      }).run(PrepareSlack.make({ asOwner }))
    },
    Prepared: ($, { app }) =>
      $.model.adding === null ? $.model : $.evolve({ adding: { ...$.model.adding, app } }),
    StoppedAdding: $ => $.evolve({ adding: null, error: null }),
    Typed: ($, { field, value }) =>
      $.model.adding === null
        ? $.model
        : $.evolve({ adding: { ...$.model.adding, [field]: value } }),
    Submitted: $ => {
      const { adding } = $.model
      if (adding === null || adding.app === null) return $.model
      const { mode } = adding.app
      const { botToken, secret } = adding
      const userToken = adding.asOwner ? adding.userToken : null
      return $.evolve({ busy: true, error: null }).run(
        ChangeSlack.make({
          change: { kind: 'connect', app: { mode, botToken, userToken, secret } },
        }),
      )
    },
    ShowedRequest: $ =>
      $.model.adding === null
        ? $.model
        : $.evolve({ adding: { ...$.model.adding, asksAdmin: true } }),
    Copied: $ => {
      const { adding } = $.model
      if (adding === null || adding.app === null || adding.copied) return $.model
      return $.evolve({ adding: { ...adding, copied: true } }).run(
        CopySlackRequest.make({ text: adding.app.request }),
      )
    },
    ToggledWorkspace: ($, { id }) =>
      $.evolve({ openWorkspace: $.model.openWorkspace === id ? null : id }),
  },
  view: (h, model) => {
    const status = queryValue(h.queries.slack)
    const bridges = queryValue(h.queries.bridges)
    if (status === undefined || bridges === undefined) {
      const problem = loadProblem(h.queries.slack) ?? loadProblem(h.queries.bridges)
      return Page(
        h,
        { title: 'Slack' },
        problem === null
          ? SettingsSkeleton(h)
          : PageError(h, problem, SlackMessage.RefreshRequested()),
      )
    }
    const actions = TipButton(h, {
      key: 'refresh-slack',
      props: {
        tip: 'Refresh',
        ariaLabel: 'Refresh Slack',
        icon: 'refresh-cw',
        variant: 'ghost',
        size: 'icon-sm',
        disabled: model.busy,
      },
      onEmit: { Clicked: () => SlackMessage.RefreshRequested() },
    })
    return Page(
      h,
      { title: 'Slack', actions },
      h.div.class('contents').children(
        model.error === null ? null : h.div.class('mb-4').children(FieldError(h, model.error)),
        workspacesSection(h, status, bridges.accounts, model),
        status.workspaces.length === 0
          ? null
          : repliesSection(h, { status, disabled: model.busy, change: setOptions }),
        model.asking === null
          ? null
          : AddWorkspace(h, {
              key: `add-${model.asking}`,
              props: { again: model.asking === 'sign-in' },
              onEmit: {
                Closed: () => SlackMessage.ClosedHow(),
                ChoseApp: () => SlackMessage.StartedAdding({ asOwner: true }),
              },
            }),
      ),
    )
  },
})
