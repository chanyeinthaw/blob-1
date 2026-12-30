import { type ScheduleItem, ScheduleKind, type WatchItem } from '@blob-1/contracts'
import { Html } from 'effect/ui/html'
import { Dialog } from 'effect/ui/kit'
import { FieldError, FieldRow } from '~/components/layout/Page'
import { Picker } from '~/components/Picker'
import {
  buttonClass,
  dialogBackdropClass,
  dialogFooterClass,
  dialogHeaderClass,
  dialogPopupClass,
  dialogTitleClass,
  dialogViewportClass,
  inputClass,
  textareaClass,
} from '~/components/ui/styles'
import { cn } from '~/lib/utils'
import { SchedulesMessage } from './schedulesMessages'
import { TIMEZONE_ITEMS, formatTimestamp } from './scheduleFormat'

const CRON_PRESETS: ReadonlyArray<{ readonly label: string; readonly cron: string }> = [
  { label: 'Daily 9am', cron: '0 9 * * *' },
  { label: 'Weekdays 9am', cron: '0 9 * * 1-5' },
  { label: 'Hourly', cron: '0 * * * *' },
]

export function renderWatchDetailDialog(
  h: Html.H<typeof SchedulesMessage.Type>,
  watches: ReadonlyArray<WatchItem>,
  selectedId: string | null,
  timezone: string,
  busy: boolean,
) {
  const watch = watches.find(item => item.id === selectedId) ?? null
  const close = SchedulesMessage.SelectedWatch({ id: null })
  return Dialog(h, {
    key: 'watch',
    props: { open: watch !== null },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => close,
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
                watch !== null
                  ? h.div.class('contents').children(
                      h.div
                        .class(dialogHeaderClass)
                        .children(dialog.title(h.h2).class(dialogTitleClass).children('Watch')),
                      h.div
                        .class('space-y-2 text-sm')
                        .children(
                          h.p
                            .class('text-foreground whitespace-pre-wrap [overflow-wrap:anywhere]')
                            .children(watch.text),
                          watch.until !== null
                            ? h.p
                                .class('font-mono text-xs text-muted-foreground')
                                .children(`Until ${formatTimestamp(watch.until, timezone)}`)
                            : null,
                        ),
                      h.div.class(`${dialogFooterClass} mt-4`).children(
                        h.button
                          .attrs({ type: 'button' })
                          .class(buttonClass({ variant: 'ghost' }))
                          .on('click', close)
                          .children('Close'),
                        h.button
                          .attrs({ type: 'button' })
                          .disabled(busy)
                          .class(buttonClass({ variant: 'destructive' }))
                          .on(
                            'click',
                            SchedulesMessage.RunAction({
                              action: { kind: 'removeWatch', id: watch.id },
                            }),
                          )
                          .children('Delete'),
                      ),
                    )
                  : null,
              ),
          ),
      ) ?? h.text(''),
  })
}

export function renderScheduleDetailDialog(
  h: Html.H<typeof SchedulesMessage.Type>,
  schedule: ScheduleItem | null,
  busy: boolean,
) {
  return Dialog(h, {
    key: 'schedule',
    props: { open: schedule !== null },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => SchedulesMessage.SelectedEvent({ id: null }),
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
                schedule !== null
                  ? h.div.class('contents').children(
                      h.div.class(dialogHeaderClass).children(
                        dialog
                          .title(h.h2)
                          .class(dialogTitleClass)
                          .children(schedule.kind === 'cron' ? 'Recurring job' : 'Scheduled job'),
                      ),
                      h.div
                        .class('space-y-2 text-sm')
                        .children(
                          h.p
                            .class('text-foreground whitespace-pre-wrap [overflow-wrap:anywhere]')
                            .children(schedule.text),
                          h.p
                            .class('font-mono text-xs text-muted-foreground')
                            .children(schedule.when),
                        ),
                      h.div.class(`${dialogFooterClass} mt-4`).children(
                        h.button
                          .attrs({ type: 'button' })
                          .class(buttonClass({ variant: 'ghost' }))
                          .on('click', SchedulesMessage.SelectedEvent({ id: null }))
                          .children('Close'),
                        h.button
                          .attrs({ type: 'button' })
                          .disabled(busy)
                          .class(buttonClass({ variant: 'destructive' }))
                          .on(
                            'click',
                            SchedulesMessage.RunAction({
                              action: { kind: 'removeSchedule', id: schedule.id },
                            }),
                          )
                          .children('Delete'),
                      ),
                    )
                  : null,
              ),
          ),
      ) ?? h.text(''),
  })
}

export function renderAddScheduleDialog(
  h: Html.H<typeof SchedulesMessage.Type>,
  model: {
    readonly addScheduleOpen: boolean
    readonly addScheduleKind: ScheduleKind
    readonly addScheduleText: string
    readonly addScheduleWhen: string
    readonly addScheduleTimezone: string
    readonly addScheduleError: string | null
    readonly busy: boolean
  },
) {
  return Dialog(h, {
    key: 'add-schedule',
    props: { open: model.addScheduleOpen },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => SchedulesMessage.ClosedAddSchedule(),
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
                    dialog.title(h.h2).class(dialogTitleClass).children('New scheduled job'),
                  ),
                h.form
                  .class('space-y-1')
                  .on('submit', SchedulesMessage.SubmittedAddSchedule())
                  .children(
                    FieldRow(
                      h,
                      { labelId: 'sched-kind-label', label: 'Type' },
                      h.div
                        .attrs({ role: 'group', 'aria-labelledby': 'sched-kind-label' })
                        .class(
                          'inline-flex h-7 items-center gap-0.5 rounded-[8px] bg-secondary p-0.5',
                        )
                        .children(
                          (['at', 'cron'] as const).map(k =>
                            h.button
                              .key(k)
                              .attrs({
                                type: 'button',
                                'aria-pressed': model.addScheduleKind === k ? 'true' : 'false',
                              })
                              .class(
                                cn(
                                  'h-full rounded-[6px] px-2.5 text-[12px] font-medium transition-colors',
                                  model.addScheduleKind === k
                                    ? 'bg-card text-foreground shadow-[var(--shadow-card)]'
                                    : 'text-muted-foreground hover:text-foreground',
                                ),
                              )
                              .on('click', SchedulesMessage.SetAddScheduleKind({ kind: k }))
                              .children(k === 'at' ? 'One-time' : 'Recurring (cron)'),
                          ),
                        ),
                    ),
                    FieldRow(
                      h,
                      { id: 'sched-text', label: 'Task' },
                      h.textarea
                        .attrs({
                          id: 'sched-text',
                          rows: '3',
                          placeholder: 'What should Blob-1 do?',
                        })
                        .value(model.addScheduleText)
                        .class(textareaClass())
                        .on('input', ({ value }) =>
                          SchedulesMessage.SetAddScheduleField({ field: 'text', value }),
                        ),
                    ),
                    FieldRow(
                      h,
                      {
                        id: 'sched-when',
                        label: model.addScheduleKind === 'cron' ? 'Cron' : 'When',
                      },
                      h.div.class('flex flex-col gap-1.5').children(
                        h.input
                          .attrs({
                            id: 'sched-when',
                            type: model.addScheduleKind === 'at' ? 'datetime-local' : 'text',
                            placeholder:
                              model.addScheduleKind === 'cron' ? '0 9 * * *' : '2026-12-20T09:00',
                          })
                          .value(model.addScheduleWhen)
                          .class(inputClass('font-mono'))
                          .on('input', ({ value }) =>
                            SchedulesMessage.SetAddScheduleField({ field: 'when', value }),
                          ),
                        model.addScheduleKind === 'cron'
                          ? h.div.class('flex flex-wrap gap-1').children(
                              CRON_PRESETS.map(preset =>
                                h.button
                                  .key(preset.cron)
                                  .attrs({ type: 'button' })
                                  .class(buttonClass({ variant: 'secondary', size: 'xs' }))
                                  .on(
                                    'click',
                                    SchedulesMessage.SetAddScheduleField({
                                      field: 'when',
                                      value: preset.cron,
                                    }),
                                  )
                                  .children(preset.label),
                              ),
                            )
                          : null,
                      ),
                    ),
                    FieldRow(
                      h,
                      { labelId: 'sched-tz-label', label: 'Timezone' },
                      Picker(h, {
                        key: 'add-sched-tz',
                        props: {
                          items: TIMEZONE_ITEMS,
                          value: model.addScheduleTimezone,
                          ariaLabelledby: 'sched-tz-label',
                        },
                        onEmit: {
                          Changed: ({ value }) =>
                            value
                              ? SchedulesMessage.SetAddScheduleField({ field: 'timezone', value })
                              : undefined,
                        },
                      }),
                    ),
                    model.addScheduleError ? FieldError(h, model.addScheduleError) : null,
                    h.div.class(`${dialogFooterClass} mt-4`).children(
                      h.button
                        .attrs({ type: 'button' })
                        .class(buttonClass({ variant: 'ghost' }))
                        .on('click', SchedulesMessage.ClosedAddSchedule())
                        .children('Cancel'),
                      h.button
                        .attrs({ type: 'submit' })
                        .disabled(
                          model.busy ||
                            !model.addScheduleText.trim() ||
                            !model.addScheduleWhen.trim(),
                        )
                        .class(buttonClass())
                        .children('Create'),
                    ),
                  ),
              ),
          ),
      ) ?? h.text(''),
  })
}

export function renderAddWatchDialog(
  h: Html.H<typeof SchedulesMessage.Type>,
  model: {
    readonly addWatchOpen: boolean
    readonly addWatchText: string
    readonly addWatchUntil: string
    readonly busy: boolean
  },
) {
  return Dialog(h, {
    key: 'add-watch',
    props: { open: model.addWatchOpen },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => SchedulesMessage.ClosedAddWatch(),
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
                  .children(dialog.title(h.h2).class(dialogTitleClass).children('New watch')),
                h.form
                  .class('space-y-1')
                  .on('submit', SchedulesMessage.SubmittedAddWatch())
                  .children(
                    FieldRow(
                      h,
                      { id: 'watch-text', label: 'Condition' },
                      h.textarea
                        .attrs({
                          id: 'watch-text',
                          rows: '3',
                          placeholder: 'What should Blob-1 keep an eye on?',
                        })
                        .value(model.addWatchText)
                        .class(textareaClass())
                        .on('input', ({ value }) =>
                          SchedulesMessage.SetAddWatchField({ field: 'text', value }),
                        ),
                    ),
                    FieldRow(
                      h,
                      { id: 'watch-until', label: 'Until' },
                      h.input
                        .attrs({ id: 'watch-until', type: 'datetime-local' })
                        .value(model.addWatchUntil)
                        .class(inputClass('font-mono'))
                        .on('input', ({ value }) =>
                          SchedulesMessage.SetAddWatchField({ field: 'until', value }),
                        ),
                    ),
                    h.div.class(`${dialogFooterClass} mt-4`).children(
                      h.button
                        .attrs({ type: 'button' })
                        .class(buttonClass({ variant: 'ghost' }))
                        .on('click', SchedulesMessage.ClosedAddWatch())
                        .children('Cancel'),
                      h.button
                        .attrs({ type: 'submit' })
                        .disabled(model.busy || !model.addWatchText.trim())
                        .class(buttonClass())
                        .children('Add watch'),
                    ),
                  ),
              ),
          ),
      ) ?? h.text(''),
  })
}
