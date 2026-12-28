import { Api } from '@blob-1/client/api'
import { Effect, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { GlobeIcon } from '~/components/icons'
import { Page, PageError, Section } from '~/components/layout/Page'
import { SettingsSkeleton } from '~/components/layout/Skeleton'
import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
import { Switch } from '~/components/ui/Switch'
import { buttonClass } from '~/components/ui/styles'
import { Picker } from '~/components/Picker'
import {
  GeneralQuery,
  InvalidateQueries,
  McpQuery,
  queryErrorMessage,
  queryValue,
} from '~/lib/queries'

import { ReadFilesRow } from '~/features/files/ReadFilesRow'
import { NotificationsRow } from './NotificationsSection'
import { UsageSection } from './UsageSection'

function listTimezones(): ReadonlyArray<{ readonly value: string; readonly label: string }> {
  const zones = Intl.supportedValuesOf('timeZone')
  const all = zones.includes('UTC') ? zones : ['UTC', ...zones]
  return all.map(z => ({ value: z, label: z }))
}

const TIMEZONE_ITEMS = listTimezones()

const GeneralMessage = UiSchema.TaggedEnum({
  RefreshRequested: {},
  UpdatedDraft: { value: Schema.String },
  SavedInstructions: {},
  ResetInstructions: {},
  ChangedTimezone: { timezone: Schema.String },
  ToggledCodeMode: { enabled: Schema.Boolean },
  MutationDone: { resetDraft: Schema.Boolean },
})

export class MutateGeneral extends Command.Service<MutateGeneral>()('general/Mutate', {
  args: {
    action: Schema.Union([
      Schema.Struct({ kind: Schema.Literal('setInstructions'), text: Schema.String }),
      Schema.Struct({ kind: Schema.Literal('resetInstructions') }),
      Schema.Struct({ kind: Schema.Literal('setTimezone'), timezone: Schema.String }),
      Schema.Struct({ kind: Schema.Literal('setCodeMode'), enabled: Schema.Boolean }),
    ]),
  },
  success: GeneralMessage,
  invalidates: () => [GeneralQuery, McpQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ action }) => {
        const write = (() => {
          switch (action.kind) {
            case 'setInstructions':
              return api.request('general.setInstructions', { text: action.text })
            case 'resetInstructions':
              return api.request('general.resetInstructions', {})
            case 'setTimezone':
              return api.request('general.setTimezone', { timezone: action.timezone })
            case 'setCodeMode':
              return api.request('general.setCodeMode', { enabled: action.enabled })
          }
        })()
        return write.pipe(
          Effect.match({
            onSuccess: () =>
              GeneralMessage.MutationDone({
                resetDraft:
                  action.kind === 'setInstructions' || action.kind === 'resetInstructions',
              }),
            onFailure: () => GeneralMessage.MutationDone({ resetDraft: false }),
          }),
        )
      }
    }),
  )
}

export const GeneralPage = Html.component({
  name: 'GeneralPage',
  model: Schema.Struct({
    draft: Schema.NullOr(Schema.String),
    saving: Schema.Boolean,
  }),
  message: GeneralMessage,
  queries: {
    general: {
      query: GeneralQuery,
      args: () => ({}),
    },
  },
}).make({
  init: () => ({
    draft: null,
    saving: false,
  }),
  update: {
    RefreshRequested: $ =>
      $.run(InvalidateQueries.make({ keys: ['general'] }).pipe(Command.asNoop)),
    UpdatedDraft: ($, { value }) => {
      const serverText = AsyncResult.isSuccess($.queries.general)
        ? $.queries.general.value.instructions.text
        : null
      return $.evolve({
        draft: serverText !== null && value === serverText ? null : value,
      })
    },
    SavedInstructions: $ => {
      if ($.model.saving || $.model.draft === null) return $.model
      return $.evolve({ saving: true }).run(
        MutateGeneral.make({ action: { kind: 'setInstructions', text: $.model.draft } }),
      )
    },
    ResetInstructions: $ =>
      $.evolve({ saving: true }).run(MutateGeneral.make({ action: { kind: 'resetInstructions' } })),
    ChangedTimezone: ($, { timezone }) =>
      $.evolve({ saving: true }).run(
        MutateGeneral.make({ action: { kind: 'setTimezone', timezone } }),
      ),
    ToggledCodeMode: ($, { enabled }) =>
      $.evolve({ saving: true }).run(
        MutateGeneral.make({ action: { kind: 'setCodeMode', enabled } }),
      ),
    MutationDone: ($, { resetDraft }) =>
      $.evolve({
        saving: false,
        draft: resetDraft ? null : $.model.draft,
      }),
  },
  view: (h, model) => {
    const general = h.queries.general
    const data = queryValue(general)
    if (data === undefined) {
      if (AsyncResult.isFailure(general)) {
        const message = queryErrorMessage(general, 'Failed to load settings')
        return Page(
          h,
          { title: 'General' },
          PageError(h, message, GeneralMessage.RefreshRequested()),
        )
      }
      return Page(h, { title: 'General' }, SettingsSkeleton(h))
    }
    const draftValue = model.draft ?? data.instructions.text
    const changed = draftValue !== data.instructions.text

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
                .value(draftValue)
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
              ReadFilesRow(h, { key: 'read-files' }),
            ),
        ),
        Section(
          h,
          'Experimental',
          h.div
            .class(
              'flex items-center justify-between gap-3 rounded-[10px] border border-border bg-card px-4 py-3 shadow-[var(--shadow-card)]',
            )
            .children(
              h.p.class('text-[13px] font-medium text-foreground').children('Code mode for tasks'),
              Switch(h, {
                key: 'code-mode',
                props: {
                  checked: data.codeMode,
                  disabled: model.saving,
                  ariaLabel: 'Code mode for tasks',
                },
                onEmit: {
                  CheckedChanged: ({ checked }) =>
                    GeneralMessage.ToggledCodeMode({ enabled: checked }),
                },
              }),
            ),
        ),
        UsageSection(h, { key: 'usage' }),
      ),
    )
  },
})
