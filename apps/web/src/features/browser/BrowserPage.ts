import { Api } from '@blob-1/client/api'
import type { BrowserStatus } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Dialog } from 'effect/ui/kit'

import { lineIcon } from '~/components/Icon'
import { DownloadIcon, GlobeIcon, PlusIcon } from '~/components/icons'
import {
  EmptyState,
  FieldError,
  FieldRow,
  Page,
  PageError,
  tableRowHoverClassName,
} from '~/components/layout/Page'
import { TableSkeleton } from '~/components/layout/Skeleton'
import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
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
import { BrowserStatusQuery, InvalidateQueries, queryErrorMessage, queryValue } from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'

import { progressOf } from './BrowserCards'

const Change = Schema.Struct({
  kind: Schema.Literals(['addProfile', 'clearProfile', 'removeProfile', 'install', 'uninstall']),
  name: Schema.String,
})

/** The usual profile, and the one that Blob-1 reads Slack in. */
const STAYS = new Set(['default', 'Slack'])

const BrowserMessage = UiSchema.TaggedEnum({
  RefreshRequested: {},
  OpenedAdd: {},
  ClosedAdd: {},
  UpdatedName: { value: Schema.String },
  SubmittedAdd: {},
  Changed: { change: Change },
  Done: { error: Schema.NullOr(Schema.String) },
})

export class ChangeBrowser extends Command.Service<ChangeBrowser>()('browser/Change', {
  args: { change: Change },
  success: BrowserMessage,
  invalidates: () => [BrowserStatusQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const send = ({ kind, name }: typeof Change.Type) => {
        if (kind === 'install') return api.request('browser.install', {})
        if (kind === 'uninstall') return api.request('browser.uninstall', {})
        return api.request(`browser.${kind}`, { name })
      }
      return ({ change }) =>
        send(change).pipe(
          Effect.match({
            onSuccess: () => BrowserMessage.Done({ error: null }),
            onFailure: err => BrowserMessage.Done({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export const BrowserPage = Html.component({
  name: 'BrowserPage',
  model: Schema.Struct({
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    addOpen: Schema.Boolean,
    draftName: Schema.String,
  }),
  message: BrowserMessage,
  queries: {
    status: {
      query: BrowserStatusQuery,
      args: () => ({}),
    },
  },
}).make({
  init: () => ({ busy: false, error: null, addOpen: false, draftName: '' }),
  update: {
    RefreshRequested: $ =>
      $.run(InvalidateQueries.make({ keys: ['browser'] }).pipe(Command.asNoop)),
    OpenedAdd: $ => $.evolve({ addOpen: true, error: null, draftName: '' }),
    ClosedAdd: $ => $.evolve({ addOpen: false, error: null }),
    UpdatedName: ($, { value }) => $.evolve({ draftName: value, error: null }),
    SubmittedAdd: $ =>
      $.evolve({ busy: true, error: null }).run(
        ChangeBrowser.make({ change: { kind: 'addProfile', name: $.model.draftName } }),
      ),
    Changed: ($, { change }) =>
      $.evolve({ busy: true, error: null }).run(ChangeBrowser.make({ change })),
    Done: ($, { error }) =>
      $.evolve({ busy: false, error, addOpen: error !== null && $.model.addOpen }),
  },
  view: (h, model) => {
    const result = h.queries.status
    const data = queryValue(result)
    if (data === undefined) {
      if (AsyncResult.isFailure(result)) {
        const message = queryErrorMessage(result, 'Failed to load the browser')
        return Page(
          h,
          { title: 'Browser', width: 'full' },
          PageError(h, message, BrowserMessage.RefreshRequested()),
        )
      }
      return Page(h, { title: 'Browser', width: 'full' }, TableSkeleton(h))
    }
    if (data.version === '')
      return Page(h, { title: 'Browser', width: 'full' }, notInstalled(h, data, model))

    const add = h.button
      .attrs({ type: 'button' })
      .class(buttonClass({ size: 'sm' }))
      .on('click', BrowserMessage.OpenedAdd())
      .children(PlusIcon(h, { className: 'size-3.5' }), 'Add profile')

    const confirm = (
      kind: 'clearProfile' | 'removeProfile' | 'uninstall',
      name: string,
      words: { readonly title: string; readonly detail: string; readonly label: string },
    ) =>
      ConfirmDialog(h, {
        key: `browser-${kind}-${name}`,
        props: {
          title: words.title,
          detail: words.detail,
          confirmLabel: words.label,
          triggerLabel: words.label,
          triggerAriaLabel: `${words.label} ${name}`,
          triggerVariant: 'ghost',
          triggerSize: 'xs',
          disabled: model.busy,
        },
        onEmit: { Confirmed: () => BrowserMessage.Changed({ change: { kind, name } }) },
      })

    const row = ({ name, isRunning }: BrowserStatus['profiles'][number]) =>
      h.li
        .key(name)
        .class(
          cn(
            '-mx-2 flex min-h-11 items-center gap-2 rounded-[6px] px-2 py-1.5',
            tableRowHoverClassName,
          ),
        )
        .children(
          h.span
            .class('truncate text-sm font-medium text-foreground')
            .children(name === 'default' ? 'Default' : name),
          isRunning ? h.span.class('text-xs text-muted-foreground').children('In use') : null,
          h.div.class('ml-auto flex shrink-0 gap-1').children(
            confirm('clearProfile', name, {
              title: `Clear ${name === 'default' ? 'Default' : name}?`,
              detail: 'It is signed out everywhere, and its history goes.',
              label: 'Clear',
            }),
            STAYS.has(name)
              ? null
              : confirm('removeProfile', name, {
                  title: `Remove ${name}?`,
                  detail: 'Its sign-ins go with it.',
                  label: 'Remove',
                }),
          ),
        )

    return Page(
      h,
      { title: 'Browser', width: 'full', actions: add },
      h.div.class('contents').children(
        model.error !== null && !model.addOpen
          ? h.div.class('mb-3').children(FieldError(h, model.error))
          : null,
        h.div
          .class(
            'flex h-9 items-center border-b border-border text-[12px] font-medium text-muted-foreground',
          )
          .children('Profiles'),
        h.ul.class('flex flex-col divide-y').children(data.profiles.map(row)),
        h.div
          .class(
            'mt-6 flex items-center gap-2 border-t border-border pt-3 text-sm text-muted-foreground',
          )
          .children(
            GlobeIcon(h, { className: 'size-4 shrink-0' }),
            h.span.class('truncate tabular-nums').children(`Chrome ${data.version}`),
            h.div.class('ml-auto').children(
              confirm('uninstall', 'Chrome', {
                title: 'Remove the browser?',
                detail: 'Profiles stay.',
                label: 'Remove',
              }),
            ),
          ),
        Dialog(h, {
          props: { open: model.addOpen },
          onEmit: {
            RequestedOpen: () => undefined,
            RequestedClose: () => BrowserMessage.ClosedAdd(),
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
                          dialog.title(h.h2).class(dialogTitleClass).children('Add profile'),
                        ),
                      h.form
                        .class('space-y-1')
                        .on('submit', BrowserMessage.SubmittedAdd())
                        .children(
                          FieldRow(
                            h,
                            { id: 'profile-name', label: 'Name' },
                            h.input
                              .attrs({
                                id: 'profile-name',
                                placeholder: 'Work',
                                maxlength: '60',
                              })
                              .value(model.draftName)
                              .disabled(model.busy)
                              .class(inputClass())
                              .on('input', ({ value }) => BrowserMessage.UpdatedName({ value })),
                          ),
                          model.error !== null ? FieldError(h, model.error) : null,
                          h.div.class(`${dialogFooterClass} mt-4`).children(
                            h.button
                              .attrs({ type: 'button' })
                              .disabled(model.busy)
                              .class(buttonClass({ variant: 'ghost' }))
                              .on('click', BrowserMessage.ClosedAdd())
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

function notInstalled(
  h: Html.H<typeof BrowserMessage.Type>,
  data: BrowserStatus,
  model: { readonly busy: boolean; readonly error: string | null },
) {
  const progress = progressOf(data.install)
  const error = model.error ?? (data.install.stage === 'failed' ? data.install.error : null)
  return h.div.class('contents').children(
    error === null ? null : h.div.class('mb-3').children(FieldError(h, error)),
    EmptyState(h, {
      icon: lineIcon('browser'),
      text: 'No browser yet',
      action: h.button
        .attrs({ type: 'button' })
        .disabled(model.busy || progress !== null)
        .class(buttonClass({ size: 'sm' }))
        .on('click', BrowserMessage.Changed({ change: { kind: 'install', name: '' } }))
        .children(
          DownloadIcon(h, { className: 'size-3.5' }),
          h.span.class('tabular-nums').children(progress ?? `Install, ${data.size}`),
        ),
    }),
  )
}
