import { type RequestPayload, WatchLevel } from '@blob-1/contracts'
import { Schema } from 'effect'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { Section } from '~/components/layout/Page'
import { Select, type SelectOption } from '~/components/ui/Select'
import { Switch } from '~/components/ui/Switch'

/* Rows and choices that the settings of Discord, Slack and Attention share. */

type Patch = RequestPayload<'slack.set'>

export interface MessengerStatus {
  readonly answer: 'auto' | 'mention'
  readonly reply: 'auto' | 'thread' | 'inline'
}

export const levelOptions: ReadonlyArray<{ readonly value: WatchLevel; readonly label: string }> = [
  { value: 'wake', label: 'Wake & store' },
  { value: 'store', label: 'Store only' },
  { value: 'ignore', label: 'Ignore' },
]

/** The choice of a channel that has no level of its own. */
export const FOLLOW_LEVEL = 'follow'

export const levelLabel = (level: WatchLevel) =>
  levelOptions.find(option => option.value === level)?.label

export const isLevel = Schema.is(WatchLevel)

export const optionListClass =
  'mb-2 divide-y divide-border rounded-[10px] border border-border bg-card shadow-[var(--shadow-card)]'

export function optionRow<M, R = never>(h: Html.H<M>, label: string, control: View.Content<M, R>) {
  return h.div
    .class('flex min-h-12 items-center justify-between gap-4 px-4 py-2')
    .children(h.span.class('min-w-0 text-[15px] md:text-[13px]').children(label), control)
}

export function optionSwitch<M>(
  h: Html.H<M>,
  options: {
    readonly label: string
    readonly checked: boolean
    readonly disabled: boolean
    readonly change: (checked: boolean) => M
  },
) {
  return optionRow(
    h,
    options.label,
    Switch(h, {
      key: options.label,
      props: { checked: options.checked, disabled: options.disabled, ariaLabel: options.label },
      onEmit: { CheckedChanged: ({ checked }) => options.change(checked) },
    }),
  )
}

export function optionSelect<M>(
  h: Html.H<M>,
  options: {
    readonly key: string
    readonly label: string
    readonly value: string
    readonly items: ReadonlyArray<SelectOption>
    readonly disabled: boolean
    readonly pick: (value: string) => M
  },
) {
  return h.div.class('w-[192px] max-w-[52%] shrink-0 md:max-w-none').children(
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

export function repliesSection<M>(
  h: Html.H<M>,
  options: {
    readonly status: MessengerStatus
    readonly disabled: boolean
    readonly change: (patch: Patch) => M
  },
) {
  const { status, disabled, change } = options
  return Section(
    h,
    'Replies',
    h.div.class(optionListClass).children(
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
          disabled,
          pick: value => change({ answer: value === 'mention' ? 'mention' : 'auto' }),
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
          disabled,
          pick: value =>
            change({
              reply: value === 'thread' ? 'thread' : value === 'inline' ? 'inline' : 'auto',
            }),
        }),
      ),
    ),
  )
}
