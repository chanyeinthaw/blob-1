import { Api, type ApiError } from '@blob-1/client/api'
import {
  DiscordLevel,
  type DiscordPerson,
  type DiscordStatus,
  type RequestPayload,
  requests,
} from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import {
  EmptyLine,
  FieldError,
  Page,
  PageError,
  Section,
  focusRingClassName,
} from '~/components/layout/Page'
import { Picker, type PickerOption } from '~/components/Picker'
import { ChevronDownIcon, ChevronRightIcon } from '~/components/icons'
import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
import { Select, type SelectOption } from '~/components/ui/Select'
import { Switch } from '~/components/ui/Switch'
import { TipButton } from '~/components/ui/TipButton'
import { buttonClass, inputClass } from '~/components/ui/styles'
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
  Schema.Struct({ kind: Schema.Literal('options'), options: requests['discord.set'].request }),
  Schema.Struct({
    kind: Schema.Literal('level'),
    serverId: Schema.NullOr(Schema.String),
    channelId: Schema.NullOr(Schema.String),
    level: Schema.NullOr(DiscordLevel),
  }),
])

const DiscordMessage = UiSchema.TaggedEnum({
  RefreshRequested: {},
  TypedToken: { value: Schema.String },
  SubmittedToken: {},
  Changed: { change: Change },
  TypedImportant: { value: Schema.String },
  LeftImportant: {},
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
    case 'online': {
      const count = status.guilds.length
      return `${status.botName ?? 'Bot'} · ${count} ${count === 1 ? 'server' : 'servers'}`
    }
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

function personRow(
  h: Html.H<typeof DiscordMessage.Type>,
  options: {
    readonly id: string
    readonly person: DiscordPerson | undefined
    readonly action: string
    readonly disabled: boolean
    readonly onRemove: typeof DiscordMessage.Type
  },
) {
  const name = options.person?.name ?? options.id
  const detail = options.person ? `@${options.person.username} · ${options.id}` : options.id
  return h.li
    .key(options.id)
    .class('flex min-h-12 items-center gap-3 px-4 py-2')
    .children(
      h.span
        .attrs({ 'aria-hidden': 'true' })
        .class(
          'grid size-8 shrink-0 place-items-center rounded-full bg-secondary text-[13px] font-medium text-muted-foreground uppercase',
        )
        .children(name.slice(0, 1)),
      h.div
        .class('min-w-0 flex-1')
        .children(
          h.p.class('truncate text-[13px] font-medium text-foreground').children(name),
          h.p.class('truncate text-xs text-muted-foreground').children(detail),
        ),
      h.button
        .attrs({ type: 'button', 'aria-label': `${options.action} ${name}` })
        .disabled(options.disabled)
        .class(buttonClass({ variant: 'ghost', size: 'xs' }))
        .on('click', options.onRemove)
        .children(options.action),
    )
}

function errorLine(h: Html.H<typeof DiscordMessage.Type>, error: string | null) {
  return error === null ? null : h.div.class('mb-4').children(FieldError(h, error))
}

const changed = (value: typeof Change.Type) => DiscordMessage.Changed({ change: value })

function tokenSection(
  h: Html.H<typeof DiscordMessage.Type>,
  options: { readonly hasToken: boolean; readonly busy: boolean; readonly token: string },
) {
  return Section(
    h,
    'Bot token',
    h.form
      .class('flex items-center gap-2')
      .on('submit', DiscordMessage.SubmittedToken())
      .children(
        h.input
          .attrs({
            type: 'password',
            autocomplete: 'off',
            'aria-label': 'Bot token',
            placeholder: options.hasToken ? 'Replace token' : 'Paste token',
          })
          .value(options.token)
          .disabled(options.busy)
          .class(cn(inputClass(), 'flex-1'))
          .on('input', ({ value }) => DiscordMessage.TypedToken({ value })),
        h.button
          .attrs({ type: 'submit' })
          .disabled(options.busy || options.token.trim() === '')
          .class(buttonClass())
          .children('Save'),
        options.hasToken
          ? ConfirmDialog(h, {
              key: 'remove-token',
              props: {
                title: 'Remove the bot token?',
                detail: 'Discord disconnects.',
                confirmLabel: 'Remove',
                triggerAriaLabel: 'Remove bot token',
                triggerVariant: 'ghost',
                triggerSize: 'icon',
                icon: 'trash-2',
                tooltip: 'Remove token',
                disabled: options.busy,
                triggerClassName:
                  'text-muted-foreground hover:bg-destructive/10 hover:text-destructive',
              },
              onEmit: { Confirmed: () => changed({ kind: 'token', token: null }) },
            })
          : null,
      ),
  )
}

const setOptions = (options: RequestPayload<'discord.set'>) => changed({ kind: 'options', options })

const LEVELS: ReadonlyArray<{ readonly value: DiscordLevel; readonly label: string }> = [
  { value: 'wake', label: 'Wake & store' },
  { value: 'store', label: 'Store only' },
  { value: 'ignore', label: 'Ignore' },
]
const FOLLOW_SERVER = 'server'

const levelLabel = (level: DiscordLevel) => LEVELS.find(entry => entry.value === level)?.label

const isLevel = Schema.is(DiscordLevel)

function optionRow(
  h: Html.H<typeof DiscordMessage.Type>,
  label: string,
  control: View.Content<typeof DiscordMessage.Type>,
) {
  return h.div
    .class('flex min-h-12 items-center justify-between gap-4 px-4 py-2')
    .children(h.span.class('text-[15px] md:text-[13px]').children(label), control)
}

function optionSwitch(
  h: Html.H<typeof DiscordMessage.Type>,
  options: {
    readonly label: string
    readonly checked: boolean
    readonly disabled: boolean
    readonly set: (checked: boolean) => RequestPayload<'discord.set'>
  },
) {
  return optionRow(
    h,
    options.label,
    Switch(h, {
      key: options.label,
      props: {
        checked: options.checked,
        disabled: options.disabled,
        ariaLabel: options.label,
      },
      onEmit: { CheckedChanged: ({ checked }) => setOptions(options.set(checked)) },
    }),
  )
}

function optionSelect(
  h: Html.H<typeof DiscordMessage.Type>,
  options: {
    readonly key: string
    readonly label: string
    readonly value: string
    readonly items: ReadonlyArray<SelectOption>
    readonly disabled: boolean
    readonly pick: (value: string) => typeof DiscordMessage.Type
  },
) {
  return h.div.class('w-[168px] shrink-0').children(
    Select(h, {
      key: options.key,
      props: {
        value: options.value,
        items: options.items,
        disabled: options.disabled,
        ariaLabel: options.label,
        size: 'sm',
        triggerClassName: 'w-full',
      },
      onEmit: { Changed: ({ value }) => options.pick(value) },
    }),
  )
}

function repliesSection(
  h: Html.H<typeof DiscordMessage.Type>,
  status: DiscordStatus,
  busy: boolean,
) {
  return Section(
    h,
    'Replies',
    h.div.class(listClassName).children(
      optionRow(
        h,
        'Answer without a mention',
        optionSelect(h, {
          key: 'answer',
          label: 'Answer without a mention',
          value: status.answer,
          items: [
            { value: 'auto', label: 'When it fits' },
            { value: 'mention', label: 'Never' },
          ],
          disabled: busy,
          pick: value => setOptions({ answer: value === 'mention' ? 'mention' : 'auto' }),
        }),
      ),
      optionRow(
        h,
        'Where to reply',
        optionSelect(h, {
          key: 'reply',
          label: 'Where to reply',
          value: status.reply,
          items: [
            { value: 'auto', label: 'Automatic' },
            { value: 'thread', label: 'Always a thread' },
            { value: 'inline', label: 'Always the channel' },
          ],
          disabled: busy,
          pick: value =>
            setOptions({
              reply: value === 'thread' ? 'thread' : value === 'inline' ? 'inline' : 'auto',
            }),
        }),
      ),
    ),
  )
}

function watchingSection(
  h: Html.H<typeof DiscordMessage.Type>,
  status: DiscordStatus,
  options: { readonly busy: boolean; readonly important: string },
) {
  const { busy, important } = options
  return Section(
    h,
    'Watching',
    h.div.class(listClassName).children(
      optionSwitch(h, {
        label: 'Watch servers for me',
        checked: status.watch,
        disabled: busy,
        set: watch => ({ watch }),
      }),
      status.watch
        ? optionSwitch(h, {
            label: 'Wake Blob-1 when someone mentions or replies to me',
            checked: status.wakeMentions,
            disabled: busy,
            set: wakeMentions => ({ wakeMentions }),
          })
        : null,
      status.watch
        ? optionSwitch(h, {
            label: 'Wake Blob-1 for important activity',
            checked: status.wakeImportant,
            disabled: busy,
            set: wakeImportant => ({ wakeImportant }),
          })
        : null,
      status.watch && status.wakeImportant
        ? h.label.class('block px-4 py-3').children(
            h.span
              .class('mb-2 block text-[15px] md:text-[13px]')
              .children('What is important to me'),
            h.textarea
              .attrs({
                rows: '3',
                placeholder: 'Releases and outages. Questions nobody has answered.',
              })
              .value(important)
              .class(cn(inputClass(), 'h-auto min-h-20 w-full resize-y py-2 leading-relaxed'))
              .on('input', ({ value }) => DiscordMessage.TypedImportant({ value }))
              .on('blur', DiscordMessage.LeftImportant()),
          )
        : null,
      status.watch
        ? optionSwitch(h, {
            label: 'Include what is stored in check-ins',
            checked: status.checkIns,
            disabled: busy,
            set: checkIns => ({ checkIns }),
          })
        : null,
    ),
  )
}

function serversSection(
  h: Html.H<typeof DiscordMessage.Type>,
  status: DiscordStatus,
  options: { readonly busy: boolean; readonly openServer: string | null },
) {
  if (!status.watch || status.guilds.length === 0) return null
  const { busy, openServer } = options
  const serverLevel = (id: string) =>
    status.serverLevels.find(entry => entry.id === id)?.level ?? 'store'
  return Section(
    h,
    'Servers',
    h.ul.class(listClassName).children(
      status.guilds.map(guild => {
        const open = openServer === guild.id
        const level = serverLevel(guild.id)
        const channels = status.channels
          .filter(channel => channel.guildId === guild.id)
          .toSorted((a, b) => a.name.localeCompare(b.name))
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
                  .class('truncate text-[15px] font-medium md:text-[13px]')
                  .children(guild.name),
              ),
            optionSelect(h, {
              key: `server-${guild.id}`,
              label: guild.name,
              value: level,
              items: LEVELS,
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
            ? h.ul.class('divide-y divide-border/70 border-t border-border bg-muted/40').children(
                channels.map(channel =>
                  h.li
                    .key(channel.id)
                    .class('flex min-h-11 items-center justify-between gap-3 py-1.5 pr-4 pl-10')
                    .children(
                      h.span
                        .class('min-w-0 truncate text-[14px] md:text-[13px]')
                        .children(`#${channel.name}`),
                      optionSelect(h, {
                        key: `channel-${channel.id}`,
                        label: channel.name,
                        value:
                          status.channelLevels.find(entry => entry.id === channel.id)?.level ??
                          FOLLOW_SERVER,
                        items: [
                          { value: FOLLOW_SERVER, label: `Server (${levelLabel(level)})` },
                          ...LEVELS,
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
  )
}

const listClassName =
  'mb-2 divide-y divide-border rounded-[10px] border border-border bg-card shadow-[var(--shadow-card)]'

export const DiscordPage = Html.component({
  name: 'DiscordPage',
  model: Schema.Struct({
    busy: Schema.Boolean,
    token: Schema.String,
    error: Schema.NullOr(Schema.String),
    /** What is typed as important, until it is saved. */
    important: Schema.NullOr(Schema.String),
    openServer: Schema.NullOr(Schema.String),
  }),
  message: DiscordMessage,
  queries: {
    discord: {
      query: DiscordQuery,
      args: () => ({}),
    },
  },
}).make({
  init: () => ({ busy: false, token: '', error: null, important: null, openServer: null }),
  update: {
    RefreshRequested: $ => $.evolve({ busy: true, error: null }).run(RefreshDiscord.make()),
    TypedImportant: ($, { value }) => $.evolve({ important: value }),
    LeftImportant: $ => {
      const { important } = $.model
      if (important === null || important === queryValue($.queries.discord)?.important)
        return $.model
      return $.evolve({ busy: true, error: null }).run(
        ChangeDiscord.make({ change: { kind: 'options', options: { important } } }),
      )
    },
    ToggledServer: ($, { id }) => $.evolve({ openServer: $.model.openServer === id ? null : id }),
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
      $.evolve({ busy: false, error, token: error === null ? '' : $.model.token }),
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
      return Page(h, { title: 'Discord' })
    }

    const people = new Map(status.people.map(person => [person.id, person]))
    const actions = h.div.class('flex min-w-0 items-center gap-2').children(
      h.span
        .attrs({ role: 'status' })
        .class('flex min-w-0 items-center gap-2 text-xs text-muted-foreground')
        .children(
          h.span
            .attrs({ 'aria-hidden': 'true' })
            .class(cn('size-2 shrink-0 rounded-full', DOT_CLASS[status.connection])),
          h.span.class('truncate').children(statusLabel(status)),
        ),
      TipButton(h, {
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
      }),
    )

    const token = tokenSection(h, { ...model, hasToken: status.hasToken })
    const error = errorLine(h, model.error)

    if (!status.hasToken) {
      return Page(h, { title: 'Discord', actions }, h.div.class('contents').children(error, token))
    }

    return Page(
      h,
      { title: 'Discord', actions },
      h.div.class('contents').children(
        error,
        token,
        Section(
          h,
          'Your account',
          h.div.children(
            status.ownerUserId !== null
              ? h.ul.class(listClassName).children(
                  personRow(h, {
                    id: status.ownerUserId,
                    person: people.get(status.ownerUserId),
                    action: 'Clear',
                    disabled: model.busy,
                    onRemove: changed({ kind: 'owner', userId: null }),
                  }),
                )
              : null,
            Picker(h, {
              key: `owner-${status.ownerUserId ?? 'none'}`,
              props: {
                items: status.people.filter(person => !person.bot).map(personOption),
                value: null,
                freeform: USER_ID,
                placeholder:
                  status.ownerUserId === null
                    ? 'Search members or paste a user ID'
                    : 'Change account',
                ariaLabel: 'Your Discord account',
                disabled: model.busy,
                limit: 50,
              },
              onEmit: {
                Changed: ({ value }) =>
                  value !== null ? changed({ kind: 'owner', userId: value }) : undefined,
              },
            }),
          ),
        ),
        Section(
          h,
          'Home',
          Picker(h, {
            key: 'home',
            props: {
              items: homeOptions(status),
              value: status.home ?? HOME_OFF,
              placeholder: 'Search servers and channels',
              ariaLabel: 'Home destination',
              disabled: model.busy,
            },
            onEmit: {
              Changed: ({ value }) =>
                value !== null
                  ? changed({ kind: 'home', home: value === HOME_OFF ? null : value })
                  : undefined,
            },
          }),
        ),
        Section(
          h,
          'Allowed users',
          h.div.children(
            status.allowedUserIds.length > 0
              ? h.ul.class(listClassName).children(
                  status.allowedUserIds.map(id =>
                    personRow(h, {
                      id,
                      person: people.get(id),
                      action: 'Remove',
                      disabled: model.busy,
                      onRemove: changed({
                        kind: 'allowlist',
                        userIds: status.allowedUserIds.filter(other => other !== id),
                      }),
                    }),
                  ),
                )
              : EmptyLine(h, 'Only you.'),
            Picker(h, {
              key: `allow-${status.allowedUserIds.length}`,
              props: {
                items: status.people
                  .filter(
                    person =>
                      person.id !== status.ownerUserId &&
                      !status.allowedUserIds.includes(person.id),
                  )
                  .map(personOption),
                value: null,
                freeform: USER_ID,
                placeholder: 'Search members or paste a user ID',
                ariaLabel: 'Add allowed user',
                disabled: model.busy,
                limit: 50,
              },
              onEmit: {
                Changed: ({ value }) =>
                  value !== null
                    ? changed({ kind: 'allowlist', userIds: [...status.allowedUserIds, value] })
                    : undefined,
              },
            }),
          ),
        ),
        repliesSection(h, status, model.busy),
        watchingSection(h, status, {
          busy: model.busy,
          important: model.important ?? status.important,
        }),
        serversSection(h, status, { busy: model.busy, openServer: model.openServer }),
      ),
    )
  },
})
