import { Api } from '@blob-1/client/api'
import { GeneralPayload } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Toaster } from 'effect/ui/kit'

import { GlobeIcon } from '~/components/icons'
import { EmptyLine, Page, PageError, Section } from '~/components/layout/Page'
import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
import { buttonClass } from '~/components/ui/styles'
import { Picker } from '~/components/Picker'
import { changeSubscription, formatApiError, notifyError, notifySuccess } from '~/lib/runtime'

import { NotificationsRow } from './NotificationsSection'
import { UsageSection } from './UsageSection'

function listTimezones(): ReadonlyArray<{ readonly value: string; readonly label: string }> {
  const zones = Intl.supportedValuesOf('timeZone')
  const all = zones.includes('UTC') ? zones : ['UTC', ...zones]
  return all.map(z => ({ value: z, label: z }))
}

const TIMEZONE_ITEMS = listTimezones()

const GeneralMessage = UiSchema.TaggedEnum({
  Loaded: { data: GeneralPayload },
  LoadFailed: { error: Schema.String },
  RefreshRequested: {},
  UpdatedDraft: { value: Schema.String },
  SavedInstructions: {},
  ResetInstructions: {},
  ChangedTimezone: { timezone: Schema.String },
  MutationDone: { data: Schema.NullOr(GeneralPayload) },
})

export class FetchGeneral extends Command.Service<FetchGeneral>()('general/Fetch', {
  success: GeneralMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return () =>
        api.request('general.get', {}).pipe(
          Effect.match({
            onSuccess: data => GeneralMessage.Loaded({ data }),
            onFailure: err => GeneralMessage.LoadFailed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class MutateGeneral extends Command.Service<MutateGeneral>()('general/Mutate', {
  args: {
    action: Schema.Union([
      Schema.Struct({ kind: Schema.Literal('setInstructions'), text: Schema.String }),
      Schema.Struct({ kind: Schema.Literal('resetInstructions') }),
      Schema.Struct({ kind: Schema.Literal('setTimezone'), timezone: Schema.String }),
    ]),
  },
  success: GeneralMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const toaster = yield* Toaster
      return ({ action }) => {
        const write =
          action.kind === 'setInstructions'
            ? api.request('general.setInstructions', { text: action.text })
            : action.kind === 'resetInstructions'
              ? api.request('general.resetInstructions', {})
              : api.request('general.setTimezone', { timezone: action.timezone })
        return write.pipe(
          Effect.tap(() =>
            action.kind === 'setInstructions'
              ? notifySuccess(toaster, 'Instructions saved')
              : action.kind === 'resetInstructions'
                ? notifySuccess(toaster, 'Instructions reset to default')
                : notifySuccess(toaster, 'Timezone updated'),
          ),
          Effect.andThen(() => api.request('general.get', {})),
          Effect.matchEffect({
            onSuccess: data => Effect.succeed(GeneralMessage.MutationDone({ data })),
            onFailure: err =>
              notifyError(toaster, formatApiError(err)).pipe(
                Effect.as(GeneralMessage.MutationDone({ data: null })),
              ),
          }),
        )
      }
    }),
  )
}

export const GeneralPage = Html.component({
  name: 'GeneralPage',
  model: Schema.Struct({
    status: Schema.Literals(['loading', 'ready', 'error']),
    loadError: Schema.NullOr(Schema.String),
    data: Schema.NullOr(GeneralPayload),
    draft: Schema.String,
    dirty: Schema.Boolean,
    saving: Schema.Boolean,
  }),
  message: GeneralMessage,
}).make({
  init: $ =>
    $.set({
      status: 'loading',
      loadError: null,
      data: null,
      draft: '',
      dirty: false,
      saving: false,
    }).run(FetchGeneral.make()),
  subscriptions: () => [changeSubscription('general', GeneralMessage.RefreshRequested())],
  update: {
    Loaded: ($, { data }) =>
      $.evolve({
        status: 'ready',
        loadError: null,
        data,
        draft: $.model.dirty ? $.model.draft : data.instructions.text,
      }),
    LoadFailed: ($, { error }) =>
      $.model.data !== null ? $.model : $.evolve({ status: 'error', loadError: error }),
    RefreshRequested: $ => $.run(FetchGeneral.make()),
    UpdatedDraft: ($, { value }) =>
      $.evolve({
        draft: value,
        dirty: $.model.data !== null ? value !== $.model.data.instructions.text : true,
      }),
    SavedInstructions: $ =>
      $.model.saving || !$.model.dirty
        ? $.model
        : $.evolve({ saving: true }).run(
            MutateGeneral.make({ action: { kind: 'setInstructions', text: $.model.draft } }),
          ),
    ResetInstructions: $ =>
      $.evolve({ saving: true }).run(MutateGeneral.make({ action: { kind: 'resetInstructions' } })),
    ChangedTimezone: ($, { timezone }) =>
      $.evolve({ saving: true }).run(
        MutateGeneral.make({ action: { kind: 'setTimezone', timezone } }),
      ),
    MutationDone: ($, { data }) =>
      data === null
        ? $.evolve({ saving: false })
        : $.evolve({ saving: false, data, draft: data.instructions.text, dirty: false }),
  },
  view: (h, model) => {
    if (model.status === 'loading') {
      return Page(h, { title: 'General' }, EmptyLine(h, 'Loading…'))
    }
    if (model.status === 'error' || model.data === null) {
      return Page(
        h,
        { title: 'General' },
        PageError(
          h,
          model.loadError ?? 'Failed to load settings',
          GeneralMessage.RefreshRequested(),
        ),
      )
    }

    const data = model.data
    const changed = model.draft !== data.instructions.text

    return Page(
      h,
      { title: 'General' },
      h.div.class('space-y-8').children(
        Section(
          h,
          'Instructions',
          h.div
            .class('rounded-[10px] border border-border bg-card shadow-[var(--shadow-card)]')
            .children(
              h.textarea
                .attrs({
                  rows: '10',
                  'aria-label': 'Instructions',
                })
                .value(model.draft)
                .disabled(model.saving)
                .class(
                  'min-h-48 w-full resize-y border-0 bg-transparent px-4 py-3 font-mono text-[15px] leading-relaxed text-foreground shadow-none outline-none placeholder:text-muted-foreground focus-visible:ring-0 disabled:opacity-50 md:text-xs',
                )
                .on('input', ({ value }) => GeneralMessage.UpdatedDraft({ value }))
                .on('blur', GeneralMessage.SavedInstructions()),
            ),
          {
            action: h.div.class('flex items-center gap-2').children(
              model.saving
                ? h.span.class('text-xs text-muted-foreground').children('Saving…')
                : changed
                  ? h.button
                      .attrs({ type: 'button' })
                      .class(buttonClass({ size: 'xs' }))
                      .on('click', GeneralMessage.SavedInstructions())
                      .children('Save')
                  : null,
              data.instructions.isDefault
                ? null
                : ConfirmDialog(h, {
                    key: 'reset-instructions',
                    props: {
                      title: 'Reset instructions?',
                      detail: 'Replaces your custom instructions with the built-in default.',
                      confirmLabel: 'Reset',
                      tooltip: 'Reset to default',
                      triggerAriaLabel: 'Reset instructions to default',
                      triggerVariant: 'ghost',
                      triggerSize: 'icon-xs',
                      icon: 'undo',
                      disabled: model.saving,
                    },
                    onEmit: { Confirmed: () => GeneralMessage.ResetInstructions() },
                  }),
            ),
          },
        ),
        Section(
          h,
          'Preferences',
          h.div
            .class(
              'divide-y divide-border rounded-[10px] border border-border bg-card shadow-[var(--shadow-card)]',
            )
            .children(
              h.div
                .class(
                  'flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between',
                )
                .children(
                  h.div
                    .class('flex min-w-0 items-center gap-3')
                    .children(
                      h.div
                        .class(
                          'grid size-8 shrink-0 place-items-center rounded-lg bg-secondary text-muted-foreground',
                        )
                        .children(GlobeIcon(h, { className: 'size-4' })),
                      h.div
                        .class('min-w-0')
                        .children(
                          h.p
                            .attrs({ id: 'general-tz-label' })
                            .class('text-[13px] font-medium text-foreground')
                            .children('Timezone'),
                          h.p.class('text-xs text-muted-foreground').children('IANA timezone'),
                        ),
                    ),
                  h.div.class('w-full sm:w-56').children(
                    Picker(h, {
                      key: 'general-tz',
                      props: {
                        items: TIMEZONE_ITEMS,
                        value: data.timezone,
                        placeholder: 'Search timezone',
                        emptyText: 'No timezone matches.',
                        ariaLabelledby: 'general-tz-label',
                        disabled: model.saving,
                        triggerClassName: 'h-10 font-mono text-[14px] md:h-8 md:text-xs',
                      },
                      onEmit: {
                        Changed: ({ value }) =>
                          value !== null
                            ? GeneralMessage.ChangedTimezone({ timezone: value })
                            : undefined,
                      },
                    }),
                  ),
                ),
              NotificationsRow(h, { key: 'notifications' }),
            ),
        ),
        UsageSection(h, { key: 'usage' }),
      ),
    )
  },
})
