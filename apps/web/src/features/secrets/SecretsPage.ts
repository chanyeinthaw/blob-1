import { Api } from '@blob-1/client/api'
import { SecretItem, SecretsPayload } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Dialog, Toaster } from 'effect/ui/kit'

import { CopyIcon, Link2Icon, PlusIcon } from '~/components/icons'
import {
  EmptyLine,
  FieldError,
  FieldRow,
  Page,
  PageError,
  tableRowHoverClassName,
} from '~/components/layout/Page'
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
import { changeSubscription, formatApiError, notifyError, notifySuccess } from '~/lib/runtime'
import { cn } from '~/lib/utils'

export const SECRET_NAME = /^(?!\.)[A-Za-z0-9._-]+$/

const gridClassName = 'grid grid-cols-[minmax(0,1fr)_160px_56px] items-center gap-x-3'

function formatUpdatedAt(ts: number): string {
  return new Date(ts * 1000).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

const SecretsMessage = UiSchema.TaggedEnum({
  Loaded: { payload: SecretsPayload },
  LoadFailed: { error: Schema.String },
  RefreshRequested: {},
  OpenedAdd: {},
  ClosedAdd: {},
  UpdatedName: { value: Schema.String },
  UpdatedValue: { value: Schema.String },
  SubmittedSave: {},
  ClickedRequestLink: {},
  Saved: { payload: SecretsPayload },
  LinkCreated: { url: Schema.String },
  AddFailed: { error: Schema.String },
  DismissedLink: {},
  CopiedLink: {},
  RemovedSecret: { name: Schema.String },
  RemoveDone: { payload: Schema.NullOr(SecretsPayload) },
})

export class FetchSecrets extends Command.Service<FetchSecrets>()('secrets/Fetch', {
  success: SecretsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return () =>
        api.request('secrets.list', {}).pipe(
          Effect.match({
            onSuccess: payload => SecretsMessage.Loaded({ payload }),
            onFailure: err => SecretsMessage.LoadFailed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class SaveSecret extends Command.Service<SaveSecret>()('secrets/Save', {
  args: { name: Schema.String, value: Schema.String },
  success: SecretsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const toaster = yield* Toaster
      return ({ name, value }) =>
        api.request('secrets.set', { name, value }).pipe(
          Effect.tap(() => notifySuccess(toaster, `Saved ${name}`)),
          Effect.andThen(() => api.request('secrets.list', {})),
          Effect.match({
            onSuccess: payload => SecretsMessage.Saved({ payload }),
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
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const toaster = yield* Toaster
      return ({ name }) =>
        api.request('secrets.remove', { name }).pipe(
          Effect.andThen(() => api.request('secrets.list', {})),
          Effect.matchEffect({
            onSuccess: payload => Effect.succeed(SecretsMessage.RemoveDone({ payload })),
            onFailure: err =>
              notifyError(toaster, formatApiError(err)).pipe(
                Effect.as(SecretsMessage.RemoveDone({ payload: null })),
              ),
          }),
        )
    }),
  )
}

export class CopySecretLink extends Command.Service<CopySecretLink>()('secrets/CopyLink', {
  args: { url: Schema.String },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const toaster = yield* Toaster
      return ({ url }) =>
        Effect.tryPromise(() => navigator.clipboard.writeText(url)).pipe(
          Effect.andThen(notifySuccess(toaster, 'Copied')),
          Effect.ignore,
        )
    }),
  )
}

export const SecretsPage = Html.component({
  name: 'SecretsPage',
  model: Schema.Struct({
    status: Schema.Literals(['loading', 'ready', 'error']),
    loadError: Schema.NullOr(Schema.String),
    publicUrl: Schema.NullOr(Schema.String),
    secrets: Schema.Array(SecretItem),
    linkUrl: Schema.NullOr(Schema.String),
    busy: Schema.Boolean,
    addOpen: Schema.Boolean,
    addSaving: Schema.Boolean,
    addError: Schema.NullOr(Schema.String),
    draftName: Schema.String,
    draftValue: Schema.String,
  }),
  message: SecretsMessage,
}).make({
  init: $ =>
    $.set({
      status: 'loading',
      loadError: null,
      publicUrl: null,
      secrets: [],
      linkUrl: null,
      busy: false,
      addOpen: false,
      addSaving: false,
      addError: null,
      draftName: '',
      draftValue: '',
    }).run(FetchSecrets.make()),
  subscriptions: () => [changeSubscription('secrets', SecretsMessage.RefreshRequested())],
  update: {
    Loaded: ($, { payload }) =>
      $.evolve({
        status: 'ready',
        loadError: null,
        publicUrl: payload.publicUrl,
        secrets: payload.secrets,
      }),
    LoadFailed: ($, { error }) =>
      $.model.status === 'ready' ? $.model : $.evolve({ status: 'error', loadError: error }),
    RefreshRequested: $ => $.run(FetchSecrets.make()),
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
    Saved: ($, { payload }) =>
      $.evolve({
        addOpen: false,
        addSaving: false,
        addError: null,
        publicUrl: payload.publicUrl,
        secrets: payload.secrets,
      }),
    LinkCreated: ($, { url }) =>
      $.evolve({ addOpen: false, addSaving: false, addError: null, linkUrl: url }),
    AddFailed: ($, { error }) => $.evolve({ addSaving: false, addError: error }),
    DismissedLink: $ => $.evolve({ linkUrl: null }),
    CopiedLink: $ =>
      $.model.linkUrl
        ? $.run(CopySecretLink.make({ url: $.model.linkUrl }).pipe(Command.asNoop))
        : $.model,
    RemovedSecret: ($, { name }) => $.evolve({ busy: true }).run(RemoveSecret.make({ name })),
    RemoveDone: ($, { payload }) =>
      payload === null
        ? $.evolve({ busy: false })
        : $.evolve({ busy: false, publicUrl: payload.publicUrl, secrets: payload.secrets }),
  },
  view: (h, model) => {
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
      h.button
        .attrs({ type: 'button' })
        .class(buttonClass({ size: 'sm' }))
        .on('click', SecretsMessage.OpenedAdd())
        .children(PlusIcon(h, { className: 'size-3.5' }), 'Add secret'),
    )

    if (model.status === 'loading') {
      return Page(h, { title: 'Secrets', width: 'full' }, EmptyLine(h, 'Loading…'))
    }
    if (model.status === 'error') {
      return Page(
        h,
        { title: 'Secrets', width: 'full' },
        PageError(
          h,
          model.loadError ?? 'Failed to load secrets',
          SecretsMessage.RefreshRequested(),
        ),
      )
    }

    const trimmed = model.draftName.trim()
    const validName = trimmed !== '' && SECRET_NAME.test(trimmed)

    return Page(
      h,
      { title: 'Secrets', width: 'full', actions },
      h.div.class('contents').children(
        model.linkUrl !== null
          ? h.div
              .class(
                'mb-5 flex items-center gap-2 rounded-[10px] border border-border bg-card px-3.5 py-2.5 text-xs shadow-[var(--shadow-card)]',
              )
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
        model.secrets.length === 0
          ? EmptyLine(h, 'No secrets yet.')
          : h.div.children(
              h.div
                .class(
                  cn(
                    gridClassName,
                    'h-9 border-b border-border text-[12px] font-medium text-muted-foreground',
                  ),
                )
                .children(h.span.children('Name'), h.span.children('Updated'), h.span),
              h.ul.class('flex flex-col divide-y').children(
                model.secrets.map(secret =>
                  h.li
                    .key(secret.name)
                    .class(
                      cn(
                        gridClassName,
                        '-mx-2 min-h-11 rounded-[6px] px-2 py-1.5',
                        tableRowHoverClassName,
                      ),
                    )
                    .children(
                      h.span
                        .class('truncate font-mono text-sm font-medium text-foreground')
                        .children(secret.name),
                      h.span
                        .class('text-xs text-muted-foreground tabular-nums')
                        .children(formatUpdatedAt(secret.updatedAt)),
                      h.div.class('flex justify-end').children(
                        ConfirmDialog(h, {
                          key: `del-${secret.name}`,
                          props: {
                            title: `Delete ${secret.name}?`,
                            detail:
                              'Extensions using this secret will no longer be able to read it.',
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
                            model.publicUrl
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
