import { Api } from '@blob-1/client/api'
import type { Webhook } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Dialog } from 'effect/ui/kit'

import { lineIcon } from '~/components/Icon'
import { PlusIcon } from '~/components/icons'
import {
  EmptyState,
  FieldError,
  FieldRow,
  Page,
  PageError,
  rowClassName,
  rowsClassName,
  tableRowHoverClassName,
} from '~/components/layout/Page'
import { TableSkeleton } from '~/components/layout/Skeleton'
import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
import { Switch } from '~/components/ui/Switch'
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
import { InvalidateQueries, WebhooksQuery, queryErrorMessage, queryValue } from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'

const gridClassName =
  'grid grid-cols-[minmax(0,1fr)_48px_72px] items-center gap-x-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_110px_48px_72px]'

const Change = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('create'), name: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('toggle'), id: Schema.String, enabled: Schema.Boolean }),
  Schema.Struct({ kind: Schema.Literal('remove'), id: Schema.String }),
])

const WebhooksMessage = UiSchema.TaggedEnum({
  RefreshRequested: {},
  OpenedAdd: {},
  ClosedAdd: {},
  UpdatedName: { value: Schema.String },
  SubmittedAdd: {},
  Changed: { change: Change },
  Done: { error: Schema.NullOr(Schema.String) },
  Copied: { url: Schema.String },
})

export class ChangeWebhook extends Command.Service<ChangeWebhook>()('webhooks/Change', {
  args: { change: Change },
  success: WebhooksMessage,
  invalidates: () => [WebhooksQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const send = (change: typeof Change.Type) => {
        switch (change.kind) {
          case 'create':
            return api.request('webhooks.create', { name: change.name }).pipe(Effect.asVoid)
          case 'toggle':
            return api
              .request('webhooks.setEnabled', { id: change.id, enabled: change.enabled })
              .pipe(Effect.asVoid)
          case 'remove':
            return api.request('webhooks.remove', { id: change.id }).pipe(Effect.asVoid)
        }
      }
      return ({ change }) =>
        send(change).pipe(
          Effect.match({
            onSuccess: () => WebhooksMessage.Done({ error: null }),
            onFailure: err => WebhooksMessage.Done({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class CopyWebhookUrl extends Command.Service<CopyWebhookUrl>()('webhooks/CopyUrl', {
  args: { url: Schema.String },
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ url }) =>
      Effect.tryPromise(() => navigator.clipboard.writeText(url)).pipe(Effect.ignore),
    ),
  )
}

function expiryLabel(webhook: Webhook): string {
  if (webhook.expires === null) return 'Never'
  return new Date(webhook.expires).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export const WebhooksPage = Html.component({
  name: 'WebhooksPage',
  model: Schema.Struct({
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    addOpen: Schema.Boolean,
    draftName: Schema.String,
  }),
  message: WebhooksMessage,
  queries: {
    webhooks: {
      query: WebhooksQuery,
      args: () => ({}),
    },
  },
}).make({
  init: () => ({ busy: false, error: null, addOpen: false, draftName: '' }),
  update: {
    RefreshRequested: $ =>
      $.run(InvalidateQueries.make({ keys: ['webhooks'] }).pipe(Command.asNoop)),
    OpenedAdd: $ => $.evolve({ addOpen: true, error: null, draftName: '' }),
    ClosedAdd: $ => $.evolve({ addOpen: false, error: null }),
    UpdatedName: ($, { value }) => $.evolve({ draftName: value, error: null }),
    SubmittedAdd: $ =>
      $.evolve({ busy: true, error: null }).run(
        ChangeWebhook.make({ change: { kind: 'create', name: $.model.draftName } }),
      ),
    Changed: ($, { change }) =>
      $.evolve({ busy: true, error: null }).run(ChangeWebhook.make({ change })),
    Done: ($, { error }) =>
      $.evolve({ busy: false, error, addOpen: error !== null && $.model.addOpen }),
    Copied: ($, { url }) => $.run(CopyWebhookUrl.make({ url }).pipe(Command.asNoop)),
  },
  view: (h, model) => {
    const add = h.button
      .attrs({ type: 'button' })
      .class(buttonClass({ size: 'sm' }))
      .on('click', WebhooksMessage.OpenedAdd())
      .children(PlusIcon(h, { className: 'size-3.5' }), 'Add webhook')

    const result = h.queries.webhooks
    const data = queryValue(result)
    if (data === undefined) {
      if (AsyncResult.isFailure(result)) {
        const message = queryErrorMessage(result, 'Failed to load webhooks')
        return Page(
          h,
          { title: 'Webhooks', width: 'full' },
          PageError(h, message, WebhooksMessage.RefreshRequested()),
        )
      }
      return Page(h, { title: 'Webhooks', width: 'full' }, TableSkeleton(h))
    }

    const row = (webhook: Webhook) =>
      h.li
        .key(webhook.id)
        .class(cn(gridClassName, rowClassName, tableRowHoverClassName))
        .children(
          h.span
            .class('truncate text-[17px] text-foreground md:text-sm md:font-medium')
            .children(webhook.name),
          h.code
            .class(
              'hidden truncate font-mono text-[14px] text-muted-foreground md:text-xs md:block',
            )
            .children(webhook.url),
          h.span
            .class('hidden text-[14px] text-muted-foreground md:text-xs tabular-nums md:block')
            .children(expiryLabel(webhook)),
          Switch(h, {
            key: `webhook-switch-${webhook.id}`,
            props: {
              checked: webhook.enabled,
              disabled: model.busy,
              ariaLabel: `Enable ${webhook.name}`,
            },
            onEmit: {
              CheckedChanged: ({ checked }) =>
                WebhooksMessage.Changed({
                  change: { kind: 'toggle', id: webhook.id, enabled: checked },
                }),
            },
          }),
          h.div.class('flex justify-end gap-1').children(
            TipButton(h, {
              key: `webhook-copy-${webhook.id}`,
              props: {
                tip: 'Copy URL',
                ariaLabel: `Copy the URL of ${webhook.name}`,
                icon: 'copy',
                variant: 'ghost',
                size: 'icon-xs',
              },
              onEmit: { Clicked: () => WebhooksMessage.Copied({ url: webhook.url }) },
            }),
            ConfirmDialog(h, {
              key: `webhook-remove-${webhook.id}`,
              props: {
                title: `Remove ${webhook.name}?`,
                detail: 'Its URL stops working.',
                confirmLabel: 'Remove',
                triggerAriaLabel: `Remove ${webhook.name}`,
                triggerVariant: 'ghost',
                triggerSize: 'icon-xs',
                icon: 'trash-2',
                tooltip: 'Remove webhook',
                disabled: model.busy,
                triggerClassName:
                  'text-muted-foreground hover:bg-destructive/10 hover:text-destructive',
              },
              onEmit: {
                Confirmed: () =>
                  WebhooksMessage.Changed({ change: { kind: 'remove', id: webhook.id } }),
              },
            }),
          ),
        )

    return Page(
      h,
      {
        title: 'Webhooks',
        width: 'full',
        actions: data.webhooks.length === 0 ? undefined : add,
      },
      h.div.class('contents').children(
        model.error !== null && !model.addOpen
          ? h.div.class('mb-3').children(FieldError(h, model.error))
          : null,
        data.webhooks.length === 0
          ? EmptyState(h, { icon: lineIcon('webhooks'), text: 'No webhooks yet', action: add })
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
                  h.span.class('hidden md:block').children('URL'),
                  h.span.class('hidden md:block').children('Expires'),
                  h.span.children('On'),
                  h.span,
                ),
              h.ul.class(rowsClassName).children(data.webhooks.map(row)),
            ),
        Dialog(h, {
          props: { open: model.addOpen },
          onEmit: {
            RequestedOpen: () => undefined,
            RequestedClose: () => WebhooksMessage.ClosedAdd(),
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
                          dialog.title(h.h2).class(dialogTitleClass).children('Add webhook'),
                        ),
                      h.form
                        .class('space-y-1')
                        .on('submit', WebhooksMessage.SubmittedAdd())
                        .children(
                          FieldRow(
                            h,
                            { id: 'webhook-name', label: 'Name' },
                            h.input
                              .attrs({
                                id: 'webhook-name',
                                placeholder: 'github-deploys',
                                maxlength: '100',
                              })
                              .value(model.draftName)
                              .disabled(model.busy)
                              .class(inputClass())
                              .on('input', ({ value }) => WebhooksMessage.UpdatedName({ value })),
                          ),
                          model.error !== null ? FieldError(h, model.error) : null,
                          h.div.class(`${dialogFooterClass} mt-4`).children(
                            h.button
                              .attrs({ type: 'button' })
                              .disabled(model.busy)
                              .class(buttonClass({ variant: 'ghost' }))
                              .on('click', WebhooksMessage.ClosedAdd())
                              .children('Cancel'),
                            h.button
                              .attrs({ type: 'submit' })
                              .disabled(model.busy || model.draftName.trim() === '')
                              .class(buttonClass())
                              .children('Create'),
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
