import { Api, type ApiError } from '@blob-1/client/api'
import type { DiscordPerson, DiscordStatus } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { EmptyLine, FieldError, Page, PageError, Section } from '~/components/layout/Page'
import { Picker, type PickerOption } from '~/components/Picker'
import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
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
])

const DiscordMessage = UiSchema.TaggedEnum({
  RefreshRequested: {},
  TypedToken: { value: Schema.String },
  SubmittedToken: {},
  Changed: { change: Change },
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

const listClassName =
  'mb-2 divide-y divide-border rounded-[10px] border border-border bg-card shadow-[var(--shadow-card)]'

export const DiscordPage = Html.component({
  name: 'DiscordPage',
  model: Schema.Struct({
    busy: Schema.Boolean,
    token: Schema.String,
    error: Schema.NullOr(Schema.String),
  }),
  message: DiscordMessage,
  queries: {
    discord: {
      query: DiscordQuery,
      args: () => ({}),
    },
  },
}).make({
  init: () => ({ busy: false, token: '', error: null }),
  update: {
    RefreshRequested: $ => $.evolve({ busy: true, error: null }).run(RefreshDiscord.make()),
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
    const error =
      model.error !== null ? h.div.class('mb-4').children(FieldError(h, model.error)) : null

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
      ),
    )
  },
})
