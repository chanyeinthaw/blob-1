import { Api, type ApiError } from '@blob-1/client/api'
import {
  type DiscordPerson,
  type DiscordStatus,
  type RequestPayload,
  WatchLevel,
  requests,
} from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Dialog } from 'effect/ui/kit'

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
  optionSwitch,
  repliesSection,
} from '~/components/MessengerOptions'
import { Picker, type PickerOption } from '~/components/Picker'
import { ChevronDownIcon, ChevronRightIcon, MessageSquareIcon } from '~/components/icons'
import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
import { SaveIcon } from '~/components/ui/SaveIcon'
import { TipButton } from '~/components/ui/TipButton'
import {
  buttonClass,
  dialogBackdropClass,
  dialogHeaderClass,
  dialogPopupClass,
  dialogTitleClass,
  dialogViewportClass,
  inputClass,
} from '~/components/ui/styles'
import { DiscordQuery, queryErrorMessage, queryValue } from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'

const HOME_OFF = 'off'
const USER_ID = '^[0-9]{15,22}$'

const Change = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('token'), token: Schema.NullOr(Schema.String) }),
  Schema.Struct({ kind: Schema.Literal('owner'), userId: Schema.NullOr(Schema.String) }),
  Schema.Struct({ kind: Schema.Literal('home'), home: Schema.NullOr(Schema.String) }),
  Schema.Struct({ kind: Schema.Literal('allowlist'), userIds: Schema.Array(Schema.String) }),
  Schema.Struct({
    kind: Schema.Literal('replies'),
    serverId: Schema.String,
    replies: Schema.Boolean,
  }),
  Schema.Struct({ kind: Schema.Literal('options'), options: requests['discord.set'].request }),
  Schema.Struct({
    kind: Schema.Literal('level'),
    serverId: Schema.NullOr(Schema.String),
    channelId: Schema.NullOr(Schema.String),
    level: Schema.NullOr(WatchLevel),
  }),
])

const DiscordMessage = UiSchema.TaggedEnum({
  RefreshRequested: {},
  TypedToken: { value: Schema.String },
  SubmittedToken: {},
  Changed: { change: Change },
  OpenedConnect: {},
  ClosedConnect: {},
  ToggledServer: { id: Schema.String },
  Done: { error: Schema.NullOr(Schema.String) },
})

export class ChangeDiscord extends Command.Service<ChangeDiscord>()('discord/Change', {
  args: { change: Change },
  success: DiscordMessage,
  invalidates: () => [DiscordQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const send = (change: typeof Change.Type): Effect.Effect<unknown, ApiError> => {
        switch (change.kind) {
          case 'token':
            return api.request('discord.setToken', { token: change.token })
          case 'owner':
            return api.request('discord.setOwner', { userId: change.userId })
          case 'home':
            return api.request('discord.setHome', { home: change.home })
          case 'allowlist':
            return api.request('discord.setAllowlist', { userIds: change.userIds })
          case 'replies':
            return api.request('discord.setReplies', {
              serverId: change.serverId,
              replies: change.replies,
            })
          case 'options':
            return api.request('discord.set', change.options)
          case 'level': {
            const { serverId, channelId, level } = change
            return api.request('discord.setLevel', { serverId, channelId, level })
          }
        }
      }
      return ({ change }) =>
        send(change).pipe(
          Effect.match({
            onSuccess: () => DiscordMessage.Done({ error: null }),
            onFailure: err => DiscordMessage.Done({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

/** Reads servers, channels and members again. */
export class RefreshDiscord extends Command.Service<RefreshDiscord>()('discord/Refresh', {
  success: DiscordMessage,
  invalidates: () => [DiscordQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return () =>
        api.request('discord.status', { refresh: true }).pipe(
          Effect.match({
            onSuccess: () => DiscordMessage.Done({ error: null }),
            onFailure: err => DiscordMessage.Done({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

function personOption(person: DiscordPerson): PickerOption {
  return {
    value: person.id,
    label: person.bot ? `${person.name} · Bot` : person.name,
    hint: `@${person.username}`,
  }
}

function homeOptions(status: DiscordStatus): ReadonlyArray<PickerOption> {
  const options: Array<PickerOption> = [{ value: HOME_OFF, label: 'Off' }]
  if (status.ownerUserId !== null) options.push({ value: 'dm', label: 'Direct message to you' })
  for (const guild of status.guilds) {
    const channels = status.channels
      .filter(channel => channel.guildId === guild.id)
      .toSorted((a, b) => a.name.localeCompare(b.name))
    for (const channel of channels)
      options.push({ value: channel.id, label: `#${channel.name}`, group: guild.name })
  }
  if (status.home !== null && !options.some(option => option.value === status.home))
    options.push({ value: status.home, label: `Unavailable channel · ${status.home}` })
  return options
}

function statusLabel(status: DiscordStatus): string {
  switch (status.connection) {
    case 'online':
      return 'Connected'
    case 'connecting':
      return 'Connecting…'
    case 'error':
      return status.error ?? 'Connection error'
    case 'off':
      return 'Offline'
  }
}

const DOT_CLASS = {
  online: 'bg-ok',
  connecting: 'bg-ring',
  error: 'bg-destructive',
  off: 'bg-ring',
} satisfies Record<DiscordStatus['connection'], string>

function errorLine(h: Html.H<typeof DiscordMessage.Type>, error: string | null) {
  return error === null ? null : h.div.class('mb-4').children(FieldError(h, error))
}

const changed = (value: typeof Change.Type) => DiscordMessage.Changed({ change: value })

type H = Html.H<typeof DiscordMessage.Type>

/** Rows under a row, for what belongs to it. */
const nestedRowClass =
  'flex min-h-11 items-center justify-between gap-3 py-1.5 pr-4 pl-7 md:pl-10 text-[14px] md:text-[13px]'

function peopleRow(h: H, status: DiscordStatus, busy: boolean) {
  return optionRow(
    h,
    'You',
    h.div.class('w-[240px] max-w-[56%] shrink-0 md:max-w-none').children(
      Picker(h, {
        key: 'owner',
        props: {
          items: status.people.filter(person => !person.bot).map(personOption),
          value: status.ownerUserId,
          freeform: USER_ID,
          placeholder: 'Choose your account',
          ariaLabel: 'Your Discord account',
          disabled: busy,
          limit: 50,
        },
        onEmit: { Changed: ({ value }) => changed({ kind: 'owner', userId: value }) },
      }),
    ),
  )
}

function homeRow(h: H, status: DiscordStatus, busy: boolean) {
  return optionRow(
    h,
    'Copy notifications to',
    h.div.class('w-[240px] max-w-[56%] shrink-0 md:max-w-none').children(
      Picker(h, {
        key: 'home',
        props: {
          items: homeOptions(status),
          value: status.home ?? HOME_OFF,
          placeholder: 'Search servers and channels',
          ariaLabel: 'Copy notifications to',
          disabled: busy,
        },
        onEmit: {
          Changed: ({ value }) =>
            value === null
              ? undefined
              : changed({ kind: 'home', home: value === HOME_OFF ? null : value }),
        },
      }),
    ),
  )
}

function allowedRows(h: H, status: DiscordStatus, busy: boolean) {
  const { allowedUserIds } = status
  const nameOf = (id: string) => status.people.find(person => person.id === id)?.name ?? id
  return h.div.children(
    optionRow(
      h,
      'Allowed people',
      h.div.class('w-[240px] max-w-[56%] shrink-0 md:max-w-none').children(
        Picker(h, {
          key: `allow-${allowedUserIds.length}`,
          props: {
            items: status.people
              .filter(
                person => person.id !== status.ownerUserId && !allowedUserIds.includes(person.id),
              )
              .map(personOption),
            value: null,
            freeform: USER_ID,
            placeholder: 'Add someone',
            ariaLabel: 'Add an allowed person',
            disabled: busy,
            limit: 50,
          },
          onEmit: {
            Changed: ({ value }) =>
              value === null
                ? undefined
                : changed({ kind: 'allowlist', userIds: [...allowedUserIds, value] }),
          },
        }),
      ),
    ),
    allowedUserIds.map(id =>
      h.div
        .key(id)
        .class(nestedRowClass)
        .children(
          h.span.class('truncate').children(nameOf(id)),
          h.button
            .attrs({ type: 'button', 'aria-label': `Remove ${nameOf(id)}` })
            .disabled(busy)
            .class(buttonClass({ variant: 'ghost', size: 'xs' }))
            .on(
              'click',
              changed({
                kind: 'allowlist',
                userIds: allowedUserIds.filter(other => other !== id),
              }),
            )
            .children('Remove'),
        ),
    ),
  )
}

function botSection(h: H, status: DiscordStatus, busy: boolean) {
  const connect = (label: string, primary: boolean) =>
    h.button
      .attrs({ type: 'button' })
      .disabled(busy)
      .class(buttonClass({ size: 'xs', variant: primary ? 'default' : 'outline' }))
      .on('click', DiscordMessage.OpenedConnect())
      .children(label)
  if (!status.hasToken)
    return Section(
      h,
      'Bot',
      EmptyState(h, {
        icon: MessageSquareIcon,
        text: 'No bot yet',
        action: connect('Connect Bot', true),
      }),
    )
  return Section(
    h,
    'Bot',
    h.div.class(optionListClass).children(
      h.div.class('flex min-h-14 items-center gap-3 px-4 py-2').children(
        h.span
          .attrs({ 'aria-hidden': 'true' })
          .class(
            'grid size-8 shrink-0 place-items-center rounded-[8px] bg-secondary text-[13px] font-medium text-muted-foreground uppercase',
          )
          .children((status.botName ?? 'B').slice(0, 1)),
        h.div.class('min-w-0 flex-1').children(
          h.p
            .class('truncate text-[15px] font-medium md:text-[13px]')
            .children(status.botName ?? 'Bot'),
          h.p
            .attrs({ role: 'status' })
            .class('flex items-center gap-1.5 text-xs text-muted-foreground')
            .children(
              h.span
                .attrs({ 'aria-hidden': 'true' })
                .class(cn('size-1.5 shrink-0 rounded-full', DOT_CLASS[status.connection])),
              h.span.class('min-w-0').children(statusLabel(status)),
            ),
        ),
        connect('Replace Token', false),
        ConfirmDialog(h, {
          key: 'remove-token',
          props: {
            title: 'Remove the bot?',
            detail: 'Blob-1 leaves Discord. Your settings stay for the next bot.',
            confirmLabel: 'Remove',
            triggerAriaLabel: 'Remove bot',
            triggerVariant: 'ghost',
            triggerSize: 'icon-xs',
            icon: 'trash-2',
            tooltip: 'Remove bot',
            disabled: busy,
            triggerClassName:
              'text-muted-foreground hover:bg-destructive/10 hover:text-destructive',
          },
          onEmit: { Confirmed: () => changed({ kind: 'token', token: null }) },
        }),
      ),
      peopleRow(h, status, busy),
      homeRow(h, status, busy),
      allowedRows(h, status, busy),
    ),
  )
}

const CONNECT_STEPS: ReadonlyArray<readonly [title: string, note: string]> = [
  ['Create the bot', 'Make a new application there, add the icon, and open its Bot page.'],
  ['Turn on two switches', 'On the Bot page: Message Content Intent and Server Members Intent.'],
  ['Paste its token', 'Press Reset Token there and copy it.'],
]

function connectDialog(
  h: H,
  model: {
    readonly connecting: boolean
    readonly busy: boolean
    readonly token: string
    readonly error: string | null
  },
) {
  const step = (index: number) => {
    const [title, note] = CONNECT_STEPS[index] ?? ['', '']
    return h.div.class('flex gap-3').children(
      h.span
        .attrs({ 'aria-hidden': 'true' })
        .class(
          'grid size-6 shrink-0 place-items-center rounded-full bg-primary text-xs font-semibold text-primary-foreground',
        )
        .children(String(index + 1)),
      h.div
        .class('min-w-0 pt-0.5')
        .children(
          h.p.class('text-[13px] font-medium').children(title),
          h.p.class('mt-0.5 text-xs leading-relaxed text-muted-foreground').children(note),
        ),
    )
  }
  return Dialog(h, {
    props: { open: model.connecting },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => DiscordMessage.ClosedConnect(),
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
              .class(`${dialogPopupClass} sm:max-w-md`)
              .children(
                h.div
                  .class(dialogHeaderClass)
                  .children(
                    dialog.title(h.h2).class(dialogTitleClass).children('Connect a Discord bot'),
                  ),
                h.form
                  .class('flex flex-col gap-4')
                  .on('submit', DiscordMessage.SubmittedToken())
                  .children(
                    step(0),
                    h.div.class('-mt-2 flex gap-2 pl-9').children(
                      h.a
                        .attrs({
                          href: 'https://discord.com/developers/applications',
                          target: '_blank',
                          rel: 'noreferrer',
                        })
                        .class(buttonClass({ size: 'sm' }))
                        .children('Open Discord'),
                      SaveIcon(h),
                    ),
                    step(1),
                    step(2),
                    h.input
                      .attrs({
                        type: 'password',
                        autocomplete: 'off',
                        'aria-label': 'Bot token',
                        placeholder: 'Bot token',
                      })
                      .value(model.token)
                      .disabled(model.busy)
                      .class(cn(inputClass(), '-mt-2 ml-9 w-auto'))
                      .on('input', ({ value }) => DiscordMessage.TypedToken({ value })),
                    model.error === null ? null : FieldError(h, model.error),
                    h.div.class('flex justify-end gap-2').children(
                      h.button
                        .attrs({ type: 'button' })
                        .class(buttonClass({ variant: 'ghost' }))
                        .on('click', DiscordMessage.ClosedConnect())
                        .children('Cancel'),
                      h.button
                        .attrs({ type: 'submit' })
                        .disabled(model.busy || model.token.trim() === '')
                        .class(buttonClass())
                        .children(model.busy ? 'Connecting…' : 'Connect'),
                    ),
                  ),
              ),
          ),
      ) ?? h.text(''),
  })
}

/** How many of a server's channels there are, and how many differ from it. */
function channelCount(total: number, own: number): string {
  const count = `${total} channel${total === 1 ? '' : 's'}`
  return own === 0 ? count : `${count} · ${own} different`
}

const setOptions = (options: RequestPayload<'discord.set'>) => changed({ kind: 'options', options })

function serversSection(
  h: Html.H<typeof DiscordMessage.Type>,
  status: DiscordStatus,
  options: { readonly busy: boolean; readonly openServer: string | null },
) {
  // Without a connection its servers are not known.
  if (status.connection !== 'online') return null
  const { busy, openServer } = options
  const invite =
    status.inviteUrl === null
      ? undefined
      : h.a
          .attrs({ href: status.inviteUrl, target: '_blank', rel: 'noreferrer' })
          .class(buttonClass({ size: 'xs' }))
          .children('Add to Server')
  const serverLevel = (id: string) =>
    status.serverLevels.find(entry => entry.id === id)?.level ?? 'store'
  return Section(
    h,
    'Servers',
    status.guilds.length === 0
      ? EmptyState(h, { icon: MessageSquareIcon, text: 'No servers yet', action: invite })
      : h.ul.class(optionListClass).children(
          status.guilds.map(guild => {
            const open = openServer === guild.id
            const level = serverLevel(guild.id)
            const channels = status.channels
              .filter(channel => channel.guildId === guild.id)
              .toSorted((a, b) => a.name.localeCompare(b.name))
            const own = channels.filter(channel =>
              status.channelLevels.some(entry => entry.id === channel.id),
            ).length
            return h.li.key(guild.id).children(
              h.div.class('flex min-h-12 items-center gap-3 py-2 pr-4 pl-2').children(
                h.button
                  .attrs({ type: 'button', 'aria-expanded': open ? 'true' : 'false' })
                  .class(
                    cn(
                      'flex min-w-0 flex-1 items-center gap-2 rounded-[7px] px-2 py-1 text-left',
                      focusRingClassName,
                    ),
                  )
                  .on('click', DiscordMessage.ToggledServer({ id: guild.id }))
                  .children(
                    (open ? ChevronDownIcon : ChevronRightIcon)(h, {
                      className: 'size-3.5 shrink-0 text-muted-foreground',
                    }),
                    h.span
                      .class('min-w-0')
                      .children(
                        h.span
                          .class('block truncate text-[15px] font-medium md:text-[13px]')
                          .children(guild.name),
                        h.span
                          .class('block truncate text-xs text-muted-foreground')
                          .children(channelCount(channels.length, own)),
                      ),
                  ),
                optionSelect(h, {
                  key: `server-${guild.id}`,
                  label: guild.name,
                  value: level,
                  items: levelOptions,
                  disabled: busy,
                  pick: value =>
                    changed({
                      kind: 'level',
                      serverId: guild.id,
                      channelId: null,
                      level: isLevel(value) ? value : null,
                    }),
                }),
              ),
              open
                ? h.div
                    .class('divide-y divide-border/70 border-t border-border bg-muted/40')
                    .children(
                      optionSwitch(h, {
                        label: 'Bot replies',
                        checked: !status.silentServers.includes(guild.id),
                        disabled: busy,
                        change: replies =>
                          changed({ kind: 'replies', serverId: guild.id, replies }),
                      }),
                      channels.map(channel =>
                        h.div
                          .key(channel.id)
                          .class(nestedRowClass)
                          .children(
                            h.span.class('min-w-0 truncate').children(`#${channel.name}`),
                            optionSelect(h, {
                              key: `channel-${channel.id}`,
                              label: channel.name,
                              value:
                                status.channelLevels.find(entry => entry.id === channel.id)
                                  ?.level ?? FOLLOW_LEVEL,
                              items: [
                                { value: FOLLOW_LEVEL, label: `Default (${levelLabel(level)})` },
                                ...levelOptions,
                              ],
                              disabled: busy,
                              pick: value =>
                                changed({
                                  kind: 'level',
                                  serverId: null,
                                  channelId: channel.id,
                                  level: isLevel(value) ? value : null,
                                }),
                            }),
                          ),
                      ),
                    )
                : null,
            )
          }),
        ),
    {
      action: status.guilds.length === 0 ? undefined : invite,
    },
  )
}

export const DiscordPage = Html.component({
  name: 'DiscordPage',
  model: Schema.Struct({
    busy: Schema.Boolean,
    token: Schema.String,
    error: Schema.NullOr(Schema.String),
    openServer: Schema.NullOr(Schema.String),
    /** Whether the steps to connect a bot are open. */
    connecting: Schema.Boolean,
  }),
  message: DiscordMessage,
  queries: {
    discord: {
      query: DiscordQuery,
      args: () => ({}),
    },
  },
}).make({
  init: () => ({ busy: false, token: '', error: null, openServer: null, connecting: false }),
  update: {
    RefreshRequested: $ => $.evolve({ busy: true, error: null }).run(RefreshDiscord.make()),
    ToggledServer: ($, { id }) => $.evolve({ openServer: $.model.openServer === id ? null : id }),
    OpenedConnect: $ => $.evolve({ connecting: true, token: '', error: null }),
    ClosedConnect: $ => $.evolve({ connecting: false, token: '', error: null }),
    TypedToken: ($, { value }) => $.evolve({ token: value, error: null }),
    SubmittedToken: $ => {
      const token = $.model.token.trim()
      if (token === '') return $.model
      return $.evolve({ busy: true, error: null }).run(
        ChangeDiscord.make({ change: { kind: 'token', token } }),
      )
    },
    Changed: ($, { change }) =>
      $.evolve({ busy: true, error: null }).run(ChangeDiscord.make({ change })),
    Done: ($, { error }) =>
      $.evolve({
        busy: false,
        error,
        token: error === null ? '' : $.model.token,
        connecting: error === null ? false : $.model.connecting,
      }),
  },
  view: (h, model) => {
    const result = h.queries.discord
    const status = queryValue(result)
    if (status === undefined) {
      if (AsyncResult.isFailure(result)) {
        const message = queryErrorMessage(result, 'Failed to load Discord')
        return Page(
          h,
          { title: 'Discord' },
          PageError(h, message, DiscordMessage.RefreshRequested()),
        )
      }
      return Page(h, { title: 'Discord' }, SettingsSkeleton(h))
    }

    const actions = TipButton(h, {
      key: 'refresh-discord',
      props: {
        tip: 'Refresh',
        ariaLabel: 'Refresh Discord',
        icon: 'refresh-cw',
        variant: 'ghost',
        size: 'icon-sm',
        disabled: model.busy,
      },
      onEmit: { Clicked: () => DiscordMessage.RefreshRequested() },
    })
    return Page(
      h,
      { title: 'Discord', actions },
      h.div
        .class('contents')
        .children(
          model.connecting ? null : errorLine(h, model.error),
          botSection(h, status, model.busy),
          status.hasToken
            ? serversSection(h, status, { busy: model.busy, openServer: model.openServer })
            : null,
          status.hasToken
            ? repliesSection(h, { status, disabled: model.busy, change: setOptions })
            : null,
          connectDialog(h, model),
        ),
    )
  },
})
