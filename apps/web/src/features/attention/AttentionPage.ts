import { Api } from '@blob-1/client/api'
import { type RequestPayload, type AttentionSettings, requests } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { FieldError, Page, PageError, Section } from '~/components/layout/Page'
import {
  optionListClass,
  optionRow,
  optionSelect,
  optionSwitch,
} from '~/components/MessengerOptions'
import { inputClass } from '~/components/ui/styles'
import { AttentionQuery, queryErrorMessage, queryValue } from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'

const AttentionMessage = UiSchema.TaggedEnum({
  Changed: { patch: requests['attention.set'].request },
  Done: { error: Schema.NullOr(Schema.String) },
  TypedImportant: { value: Schema.String },
  LeftImportant: {},
  Retried: {},
})

export class ChangeAttention extends Command.Service<ChangeAttention>()('attention/Change', {
  args: { patch: requests['attention.set'].request },
  success: AttentionMessage,
  invalidates: () => [AttentionQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ patch }) =>
        api.request('attention.set', patch).pipe(
          Effect.match({
            onSuccess: () => AttentionMessage.Done({ error: null }),
            onFailure: err => AttentionMessage.Done({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

type H = Html.H<typeof AttentionMessage.Type>

const changed = (patch: RequestPayload<'attention.set'>) => AttentionMessage.Changed({ patch })

type Timing = 'mentionPause' | 'pause' | 'longestWait' | 'cooldown' | 'messages'

const seconds = (count: number) =>
  count === 0
    ? 'Off'
    : count < 60
      ? `${count} seconds`
      : count === 60
        ? '1 minute'
        : `${count / 60} minutes`

const TIMINGS: ReadonlyArray<{
  readonly name: Timing
  readonly label: string
  readonly choices: ReadonlyArray<number>
}> = [
  { name: 'mentionPause', label: 'Quiet time after a mention', choices: [5, 15, 30, 60] },
  { name: 'pause', label: 'Quiet time after other messages', choices: [30, 60, 120, 300] },
  { name: 'longestWait', label: 'Longest wait in a busy channel', choices: [60, 120, 300, 600] },
  { name: 'cooldown', label: 'Wait between wakes', choices: [0, 120, 300, 600] },
  { name: 'messages', label: 'Don’t wait after', choices: [10, 25, 50, 100] },
]

function wakingSection(h: H, settings: AttentionSettings, busy: boolean, important: string) {
  return Section(
    h,
    'What wakes Blob-1',
    h.div.class(optionListClass).children(
      optionSwitch(h, {
        label: 'Watch channels for me',
        checked: settings.watch,
        disabled: busy,
        change: watch => changed({ watch }),
      }),
      settings.watch
        ? optionSwitch(h, {
            label: 'When someone mentions me, my roles or teams, or replies to me',
            checked: settings.wakeMentions,
            disabled: busy,
            change: wakeMentions => changed({ wakeMentions }),
          })
        : null,
      settings.watch
        ? optionSwitch(h, {
            label: 'When something important happens',
            checked: settings.wakeImportant,
            disabled: busy,
            change: wakeImportant => changed({ wakeImportant }),
          })
        : null,
      h.label.class('block px-4 py-3').children(
        h.span.class('mb-2 block text-[15px] md:text-[13px]').children('What is important to me'),
        h.textarea
          .attrs({
            rows: '4',
            placeholder: 'Releases and outages. Questions nobody has answered.',
          })
          .value(important)
          .class(cn(inputClass(), 'h-auto min-h-24 w-full resize-y py-2 leading-relaxed'))
          .on('input', ({ value }) => AttentionMessage.TypedImportant({ value }))
          .on('blur', AttentionMessage.LeftImportant()),
      ),
    ),
  )
}

function timingSection(h: H, settings: AttentionSettings, busy: boolean) {
  return Section(
    h,
    'Timing',
    h.div.class(optionListClass).children(
      TIMINGS.map(({ name, label, choices }) =>
        optionRow(
          h,
          label,
          optionSelect(h, {
            key: name,
            label,
            value: String(settings[name]),
            items: choices.map(choice => ({
              value: String(choice),
              label: name === 'messages' ? `${choice} messages` : seconds(choice),
            })),
            disabled: busy,
            pick: value => changed({ [name]: Number(value) }),
          }),
        ),
      ),
    ),
  )
}

export const AttentionPage = Html.component({
  name: 'AttentionPage',
  model: Schema.Struct({
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    /** What is typed as important, until it is saved. */
    important: Schema.NullOr(Schema.String),
  }),
  message: AttentionMessage,
  queries: { attention: { query: AttentionQuery, args: () => ({}) } },
}).make({
  init: () => ({ busy: false, error: null, important: null }),
  update: {
    Changed: ($, { patch }) =>
      $.evolve({ busy: true, error: null }).run(ChangeAttention.make({ patch })),
    Done: ($, { error }) => $.evolve({ busy: false, error }),
    TypedImportant: ($, { value }) => $.evolve({ important: value }),
    LeftImportant: $ => {
      const { important } = $.model
      if (important === null || important === queryValue($.queries.attention)?.important)
        return $.model
      return $.evolve({ busy: true, error: null }).run(
        ChangeAttention.make({ patch: { important } }),
      )
    },
    Retried: $ => $.evolve({ error: null }).run(ChangeAttention.make({ patch: {} })),
  },
  view: (h, model) => {
    const result = h.queries.attention
    const settings = queryValue(result)
    if (settings === undefined) {
      if (!AsyncResult.isFailure(result)) return Page(h, { title: 'Attention' })
      const message = queryErrorMessage(result, 'Failed to load Attention')
      return Page(h, { title: 'Attention' }, PageError(h, message, AttentionMessage.Retried()))
    }
    return Page(
      h,
      { title: 'Attention' },
      h.div
        .class('contents')
        .children(
          model.error === null ? null : h.div.class('mb-4').children(FieldError(h, model.error)),
          wakingSection(h, settings, model.busy, model.important ?? settings.important),
          settings.watch ? timingSection(h, settings, model.busy) : null,
        ),
    )
  },
})
