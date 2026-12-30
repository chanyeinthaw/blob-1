import { Api } from '@blob-1/client/api'
import type { SecretOpenLink } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Dialog } from 'effect/ui/kit'

import { lineIcon } from '~/components/Icon'
import { CopyIcon, EyeIcon, KeyRoundIcon, Link2Icon, PlusIcon } from '~/components/icons'
import {
  EmptyState,
  FieldError,
  FieldRow,
  Page,
  PageError,
  cardClassName,
  rowClassName,
  rowsClassName,
  tableRowHoverClassName,
} from '~/components/layout/Page'
import { TableSkeleton } from '~/components/layout/Skeleton'
import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
import { TipButton } from '~/components/ui/TipButton'
import {
  buttonClass,
  dialogBackdropClass,
  dialogFooterClass,
  dialogHeaderClass,
  dialogPopupClass,
  dialogTitleClass,
  dialogViewportClass,
  inputClass,
} from '~/components/ui/styles'
import {
  InvalidateQueries,
  SecretCardsQuery,
  SecretLinksQuery,
  SecretsQuery,
  queryErrorMessage,
  queryValue,
} from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'

export const SECRET_NAME = /^(?!\.)[A-Za-z0-9._-]+$/

const gridClassName =
  'grid grid-cols-[minmax(0,1fr)_auto_44px] items-center gap-x-3 md:grid-cols-[minmax(0,1fr)_160px_56px]'

function formatUpdatedAt(ts: number): string {
  return new Date(ts * 1000).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

const SecretsMessage = UiSchema.TaggedEnum({
  RefreshRequested: {},
  OpenedAdd: {},
  ClosedAdd: {},
  UpdatedName: { value: Schema.String },
  UpdatedValue: { value: Schema.String },
  SubmittedSave: {},
  ClickedRequestLink: {},
  Saved: {},
  LinkCreated: { url: Schema.String },
  AddFailed: { error: Schema.String },
  DismissedLink: {},
  CopiedLink: {},
  RemovedSecret: { name: Schema.String },
  RemoveDone: {},
  CancelledLink: { id: Schema.String },
})

export class SaveSecret extends Command.Service<SaveSecret>()('secrets/Save', {
  args: { name: Schema.String, value: Schema.String },
  success: SecretsMessage,
  invalidates: () => [SecretsQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ name, value }) =>
        api.request('secrets.set', { name, value }).pipe(
          Effect.match({
            onSuccess: () => SecretsMessage.Saved(),
            onFailure: err => SecretsMessage.AddFailed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class RequestSecretLink extends Command.Service<RequestSecretLink>()('secrets/RequestLink', {
  args: { name: Schema.String },
  success: SecretsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ name }) =>
        api.request('secrets.requestLink', { name }).pipe(
          Effect.match({
            onSuccess: ({ url }) => SecretsMessage.LinkCreated({ url }),
            onFailure: err => SecretsMessage.AddFailed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class RemoveSecret extends Command.Service<RemoveSecret>()('secrets/Remove', {
  args: { name: Schema.String },
  success: SecretsMessage,
  invalidates: () => [SecretsQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ name }) =>
        api.request('secrets.remove', { name }).pipe(
          Effect.match({
            onSuccess: () => SecretsMessage.RemoveDone(),
            onFailure: () => SecretsMessage.RemoveDone(),
          }),
        )
    }),
  )
}

export class CancelSecretLink extends Command.Service<CancelSecretLink>()('secrets/CancelLink', {
  args: { id: Schema.String },
  success: SecretsMessage,
  invalidates: () => [SecretLinksQuery, SecretCardsQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      // A link used in the meantime cannot be cancelled, and the refreshed list says so.
      return ({ id }) =>
        api
          .request('secrets.cancelLink', { id })
          .pipe(Effect.ignore, Effect.as(SecretsMessage.RemoveDone()))
    }),
  )
}

export class CopySecretLink extends Command.Service<CopySecretLink>()('secrets/CopyLink', {
  args: { url: Schema.String },
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ url }) =>
      Effect.tryPromise(() => navigator.clipboard.writeText(url)).pipe(Effect.ignore),
    ),
  )
}

export const SecretsPage = Html.component({
  name: 'SecretsPage',
  model: Schema.Struct({
    linkUrl: Schema.NullOr(Schema.String),
    busy: Schema.Boolean,
    addOpen: Schema.Boolean,
    addSaving: Schema.Boolean,
    addError: Schema.NullOr(Schema.String),
    draftName: Schema.String,
    draftValue: Schema.String,
  }),
  message: SecretsMessage,
  queries: {
    secrets: {
      query: SecretsQuery,
      args: () => ({}),
    },
    links: { query: SecretLinksQuery, args: () => ({}) },
  },
}).make({
  init: () => ({
    linkUrl: null,
    busy: false,
    addOpen: false,
    addSaving: false,
    addError: null,
    draftName: '',
    draftValue: '',
  }),
  update: {
    RefreshRequested: $ =>
      $.run(InvalidateQueries.make({ keys: ['secrets'] }).pipe(Command.asNoop)),
    OpenedAdd: $ =>
      $.evolve({ addOpen: true, addSaving: false, addError: null, draftName: '', draftValue: '' }),
    ClosedAdd: $ => $.evolve({ addOpen: false, addError: null }),
    UpdatedName: ($, { value }) => $.evolve({ draftName: value, addError: null }),
    UpdatedValue: ($, { value }) => $.evolve({ draftValue: value, addError: null }),
    SubmittedSave: $ => {
      const trimmed = $.model.draftName.trim()
      if (!trimmed || !SECRET_NAME.test(trimmed)) {
        return $.evolve({
          addError: 'Use letters, numbers, dots, underscores, or hyphens (no leading dot).',
        })
      }
      return $.evolve({ addSaving: true, addError: null }).run(
        SaveSecret.make({ name: trimmed, value: $.model.draftValue }),
      )
    },
    ClickedRequestLink: $ => {
      const trimmed = $.model.draftName.trim()
      if (!trimmed || !SECRET_NAME.test(trimmed)) return $.model
      return $.evolve({ addSaving: true, addError: null }).run(
        RequestSecretLink.make({ name: trimmed }),
      )
    },
    Saved: $ => $.evolve({ addOpen: false, addSaving: false, addError: null }),
    LinkCreated: ($, { url }) =>
      $.evolve({ addOpen: false, addSaving: false, addError: null, linkUrl: url }),
    AddFailed: ($, { error }) => $.evolve({ addSaving: false, addError: error }),
    DismissedLink: $ => $.evolve({ linkUrl: null }),
    CopiedLink: $ =>
      $.model.linkUrl
        ? $.run(CopySecretLink.make({ url: $.model.linkUrl }).pipe(Command.asNoop))
        : $.model,
    RemovedSecret: ($, { name }) => $.evolve({ busy: true }).run(RemoveSecret.make({ name })),
    CancelledLink: ($, { id }) => $.evolve({ busy: true }).run(CancelSecretLink.make({ id })),
    RemoveDone: $ => $.evolve({ busy: false }),
  },
  view: (h, model) => {
    const isEmpty = queryValue(h.queries.secrets)?.secrets.length === 0
    const add = h.button
      .attrs({ type: 'button' })
      .class(buttonClass({ size: 'sm' }))
      .on('click', SecretsMessage.OpenedAdd())
      .children(PlusIcon(h, { className: 'size-3.5' }), 'Add secret')
    const actions = h.div.class('contents').children(
      TipButton(h, {
        key: 'refresh-secrets',
        props: {
          tip: 'Refresh secrets',
          ariaLabel: 'Refresh secrets',
          icon: 'refresh-cw',
          variant: 'ghost',
          size: 'icon-sm',
        },
        onEmit: { Clicked: () => SecretsMessage.RefreshRequested() },
      }),
      isEmpty ? null : add,
    )

    const result = h.queries.secrets
    const data = queryValue(result)
    if (data === undefined) {
      if (AsyncResult.isFailure(result)) {
        const message = queryErrorMessage(result, 'Failed to load secrets')
        return Page(
          h,
          { title: 'Secrets', width: 'full' },
          PageError(h, message, SecretsMessage.RefreshRequested()),
        )
      }
      return Page(h, { title: 'Secrets', width: 'full' }, TableSkeleton(h))
    }

    const { publicUrl, secrets } = data
    const trimmed = model.draftName.trim()
    const validName = trimmed !== '' && SECRET_NAME.test(trimmed)

    return Page(
      h,
      { title: 'Secrets', width: 'full', actions },
      h.div.class('contents').children(
        model.linkUrl !== null
          ? h.div
              .class(cn(cardClassName, 'mb-5 flex items-center gap-2 px-3.5 py-2.5 text-xs'))
              .children(
                h.span.class('font-medium text-muted-foreground').children('One-time link'),
                h.code.class('flex-1 truncate font-mono text-foreground').children(model.linkUrl),
                h.button
                  .attrs({ type: 'button' })
                  .class(buttonClass({ variant: 'ghost', size: 'xs' }))
                  .on('click', SecretsMessage.CopiedLink())
                  .children(CopyIcon(h, { className: 'size-3.5' }), 'Copy'),
                h.button
                  .attrs({ type: 'button' })
                  .class(buttonClass({ variant: 'ghost', size: 'xs' }))
                  .on('click', SecretsMessage.DismissedLink())
                  .children('Dismiss'),
              )
          : null,
        secrets.length === 0
          ? EmptyState(h, { icon: lineIcon('secrets'), text: 'No secrets yet', action: add })
          : h.div.children(
              h.div
                .class(
                  cn(
                    gridClassName,
                    'h-9 border-border px-4 text-[14px] font-medium text-muted-foreground md:border-b md:px-0 md:text-[12px]',
                  ),
                )
                .children(
                  h.span.children('Name'),
                  h.span.class('hidden md:block').children('Updated'),
                  h.span,
                ),
              h.ul.class(rowsClassName).children(
                secrets.map(secret =>
                  h.li
                    .key(secret.name)
                    .class(cn(gridClassName, rowClassName, tableRowHoverClassName))
                    .children(
                      h.span
                        .class(
                          'truncate md:font-mono text-[17px] text-foreground md:text-sm md:font-medium',
                        )
                        .children(secret.name),
                      h.span
                        .class('text-[14px] text-muted-foreground md:text-xs tabular-nums')
                        .children(formatUpdatedAt(secret.updatedAt)),
                      h.div.class('flex justify-end').children(
                        ConfirmDialog(h, {
                          key: `del-${secret.name}`,
                          props: {
                            title: `Delete ${secret.name}?`,
                            detail: 'Anything using this secret will no longer be able to read it.',
                            confirmLabel: 'Delete',
                            triggerAriaLabel: `Delete ${secret.name}`,
                            triggerVariant: 'ghost',
                            triggerSize: 'icon-xs',
                            icon: 'trash-2',
                            tooltip: 'Delete secret',
                            disabled: model.busy,
                            triggerClassName:
                              'text-muted-foreground hover:bg-destructive/10 hover:text-destructive',
                          },
                          onEmit: {
                            Confirmed: () => SecretsMessage.RemovedSecret({ name: secret.name }),
                          },
                        }),
                      ),
                    ),
                ),
              ),
            ),
        openLinks(h, queryValue(h.queries.links)?.links ?? [], model.busy),
        Dialog(h, {
          props: { open: model.addOpen },
          onEmit: {
            RequestedOpen: () => undefined,
            RequestedClose: () => SecretsMessage.ClosedAdd(),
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
                          dialog.title(h.h2).class(dialogTitleClass).children('Add secret'),
                        ),
                      h.form
                        .class('space-y-1')
                        .on('submit', SecretsMessage.SubmittedSave())
                        .children(
                          FieldRow(
                            h,
                            { id: 'secret-name', label: 'Name' },
                            h.input
                              .attrs({ id: 'secret-name', placeholder: 'DISCORD_TOKEN' })
                              .value(model.draftName)
                              .disabled(model.addSaving)
                              .class(inputClass('font-mono'))
                              .on('input', ({ value }) => SecretsMessage.UpdatedName({ value })),
                          ),
                          FieldRow(
                            h,
                            { id: 'secret-value', label: 'Value' },
                            h.input
                              .attrs({
                                id: 'secret-value',
                                type: 'password',
                                placeholder: 'Paste secret value',
                              })
                              .value(model.draftValue)
                              .disabled(model.addSaving)
                              .class(inputClass())
                              .on('input', ({ value }) => SecretsMessage.UpdatedValue({ value })),
                          ),
                          model.addError ? FieldError(h, model.addError) : null,
                          h.div.class(`${dialogFooterClass} mt-4`).children(
                            publicUrl
                              ? h.button
                                  .attrs({ type: 'button' })
                                  .disabled(model.addSaving || !validName)
                                  .class(buttonClass({ variant: 'outline' }))
                                  .on('click', SecretsMessage.ClickedRequestLink())
                                  .children(
                                    Link2Icon(h, { className: 'size-3.5' }),
                                    'One-time link',
                                  )
                              : null,
                            h.button
                              .attrs({ type: 'button' })
                              .disabled(model.addSaving)
                              .class(buttonClass({ variant: 'ghost' }))
                              .on('click', SecretsMessage.ClosedAdd())
                              .children('Cancel'),
                            h.button
                              .attrs({ type: 'submit' })
                              .disabled(model.addSaving || !validName || !model.draftValue)
                              .class(buttonClass())
                              .children(model.addSaving ? 'Saving…' : 'Save'),
                          ),
                        ),
                    ),
                ),
            ) ?? h.text(''),
        }),
      ),
    )
  },
})

function linkState(link: SecretOpenLink): string {
  const minutes = Math.max(1, Math.ceil((link.expiresAt - Date.now() / 1000) / 60))
  const left = minutes === 1 ? '1 minute left' : `${minutes} minutes left`
  if (link.kind === 'request') return `Waiting for a value · ${left}`
  const reader = link.sentTo === 'app' ? 'you' : link.sentTo
  return reader === '' ? `Not sent yet · ${left}` : `Shared with ${reader} · ${left}`
}

/** The one-time links nobody has used yet. */
function openLinks(
  h: Html.H<typeof SecretsMessage.Type>,
  links: ReadonlyArray<SecretOpenLink>,
  busy: boolean,
) {
  if (links.length === 0) return null
  return h.section.class('mt-8').children(
    h.h2
      .class(
        'flex h-9 items-center border-b border-border text-[12px] font-medium text-muted-foreground',
      )
      .children('Open links'),
    h.ul.class(rowsClassName).children(
      links.map(link =>
        h.li
          .key(link.id)
          .class('flex min-h-11 items-center gap-3 py-1.5')
          .children(
            (link.kind === 'share' ? EyeIcon : KeyRoundIcon)(h, {
              className: 'size-3.5 shrink-0 text-muted-foreground',
            }),
            h.div
              .class('flex min-w-0 flex-1 flex-col md:flex-row md:items-center md:gap-3')
              .children(
                h.span
                  .class('truncate text-[17px] text-foreground md:text-sm md:font-medium')
                  .children(link.title),
                h.span
                  .class('truncate text-[14px] text-muted-foreground md:text-xs')
                  .children(linkState(link)),
              ),
            h.button
              .attrs({ type: 'button', 'aria-label': `Cancel ${link.title}` })
              .disabled(busy)
              .class(buttonClass({ variant: 'ghost', size: 'xs' }))
              .on('click', SecretsMessage.CancelledLink({ id: link.id }))
              .children('Cancel'),
          ),
      ),
    ),
  )
}
