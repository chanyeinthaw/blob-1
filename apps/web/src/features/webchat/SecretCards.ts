import { Api } from '@blob-1/client/api'
import type { SecretAsk, SecretShare } from '@blob-1/contracts'
import { Duration, Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import {
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  ExternalLinkIcon,
  EyeIcon,
  KeyRoundIcon,
  XIcon,
} from '~/components/icons'
import { focusRingClassName } from '~/components/layout/Page'
import { buttonClass, inputClass } from '~/components/ui/styles'
import { queryValue, SecretCardsQuery } from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'

const Shown = Schema.Struct({ id: Schema.String, title: Schema.String, value: Schema.String })

const CardsMessage = UiSchema.TaggedEnum({
  Opened: { id: Schema.String },
  Minimized: {},
  Typed: { key: Schema.String, value: Schema.String },
  Submitted: { id: Schema.String },
  Answered: { id: Schema.String, title: Schema.String },
  ClickedDismiss: { id: Schema.String },
  Dismissed: { id: Schema.String },
  ClickedShow: { id: Schema.String, title: Schema.String, copy: Schema.Boolean },
  Revealed: { shown: Shown, copied: Schema.Boolean },
  ClickedCopy: {},
  Copied: {},
  ClosedValue: {},
  Failed: { error: Schema.String },
  NoticeEnded: {},
})

export class AnswerSecrets extends Command.Service<AnswerSecrets>()('webchat/AnswerSecrets', {
  args: {
    id: Schema.String,
    title: Schema.String,
    values: Schema.Record(Schema.String, Schema.String),
  },
  success: CardsMessage,
  invalidates: () => [SecretCardsQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id, title, values }) =>
        api.request('secrets.answer', { id, values }).pipe(
          Effect.match({
            onSuccess: () => CardsMessage.Answered({ id, title }),
            onFailure: err => CardsMessage.Failed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class DismissSecret extends Command.Service<DismissSecret>()('webchat/DismissSecret', {
  args: { id: Schema.String },
  success: CardsMessage,
  invalidates: () => [SecretCardsQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id }) =>
        api.request('secrets.dismiss', { id }).pipe(
          Effect.match({
            onSuccess: () => CardsMessage.Dismissed({ id }),
            onFailure: err => CardsMessage.Failed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

const copyText = (text: string) =>
  Effect.isSuccess(Effect.tryPromise(() => navigator.clipboard.writeText(text)))

/** Uses the share up. A value that could not be copied is still shown, because it cannot be read again. */
export class ShowSecret extends Command.Service<ShowSecret>()('webchat/ShowSecret', {
  args: { id: Schema.String, title: Schema.String, copy: Schema.Boolean },
  success: CardsMessage,
  invalidates: () => [SecretCardsQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id, title, copy }) =>
        api.request('secrets.show', { id }).pipe(
          Effect.flatMap(({ value }) =>
            (copy ? copyText(value) : Effect.succeed(false)).pipe(
              Effect.map(copied => CardsMessage.Revealed({ shown: { id, title, value }, copied })),
            ),
          ),
          Effect.catch(err => Effect.succeed(CardsMessage.Failed({ error: formatApiError(err) }))),
        )
    }),
  )
}

const CopyValue = Command.make(
  'webchat/CopySecretValue',
  { args: { value: Schema.String } },
  ({ value }) =>
    copyText(value).pipe(
      Effect.map(copied =>
        copied ? CardsMessage.Copied() : CardsMessage.Failed({ error: 'Could not copy' }),
      ),
    ),
)

const EndNotice = Command.make('webchat/EndSecretNotice', {}, () =>
  Effect.sleep(Duration.seconds(3)).pipe(Effect.as(CardsMessage.NoticeEnded())),
)

const draftKey = (id: string, name: string) => `${id}/${name}`

/** What waits for the owner over the composer: values the agent needs, and secrets it handed over. */
export const SecretCards = Html.component({
  name: 'SecretCards',
  model: Schema.Struct({
    open: Schema.NullOr(Schema.String),
    drafts: Schema.Record(Schema.String, Schema.String),
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    shown: Schema.NullOr(Shown),
    notice: Schema.NullOr(Schema.String),
  }),
  message: CardsMessage,
  queries: { cards: { query: SecretCardsQuery, args: () => ({}) } },
}).make({
  init: () => ({ open: null, drafts: {}, busy: false, error: null, shown: null, notice: null }),
  update: {
    Opened: ($, { id }) => $.evolve({ open: id, error: null, shown: null }),
    Minimized: $ => $.evolve({ open: null, error: null }),
    Typed: ($, { key, value }) =>
      $.evolve({ drafts: { ...$.model.drafts, [key]: value }, error: null }),
    Submitted: ($, { id }) => {
      const ask = queryValue($.queries.cards)?.asks.find(item => item.id === id)
      if (ask === undefined || $.model.busy) return $.model
      const values = Object.fromEntries(
        ask.fields.map(field => [field.name, $.model.drafts[draftKey(id, field.name)] ?? '']),
      )
      return $.evolve({ busy: true, error: null }).run(
        AnswerSecrets.make({ id, title: ask.title, values }),
      )
    },
    Answered: ($, { title }) =>
      $.evolve({ open: null, busy: false, drafts: {}, notice: `${title} saved` }).run(
        EndNotice.make(),
      ),
    ClickedDismiss: ($, { id }) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, error: null }).run(DismissSecret.make({ id })),
    Dismissed: ($, { id }) =>
      $.evolve({ busy: false, open: $.model.open === id ? null : $.model.open }),
    ClickedShow: ($, args) =>
      $.model.busy ? $.model : $.evolve({ busy: true, error: null }).run(ShowSecret.make(args)),
    Revealed: ($, { shown, copied }) =>
      copied
        ? $.evolve({ busy: false, open: null, notice: 'Copied' }).run(EndNotice.make())
        : $.evolve({ busy: false, open: null, shown }),
    ClickedCopy: $ =>
      $.model.shown === null ? $.model : $.run(CopyValue.make({ value: $.model.shown.value })),
    Copied: $ => $.evolve({ shown: null, notice: 'Copied' }).run(EndNotice.make()),
    ClosedValue: $ => $.evolve({ shown: null, error: null }),
    Failed: ($, { error }) => $.evolve({ busy: false, error }),
    NoticeEnded: $ => $.evolve({ notice: null }),
  },
  view: (h, model) => {
    const cards = queryValue(h.queries.cards)
    const asks = cards?.asks ?? []
    const shares = cards?.shares ?? []
    const ask = asks.find(item => item.id === model.open)
    const share = shares.find(item => item.id === model.open)
    const openCard =
      model.shown !== null
        ? valueCard(h, model.shown, model.error)
        : ask !== undefined
          ? askCard(h, ask, model)
          : share !== undefined
            ? shareCard(h, share, model)
            : null
    const pills = [
      ...asks.filter(item => item !== ask).map(item => askPill(h, item)),
      ...shares.filter(item => item !== share).map(item => sharePill(h, item, model.busy)),
    ]
    return h.div.class('flex flex-col gap-1.5 empty:hidden').children(
      openCard,
      pills.length > 0 || model.notice !== null
        ? h.div.class('flex flex-wrap gap-1.5').children(
            ...pills,
            model.notice === null
              ? null
              : h.output
                  .key('notice')
                  .class(cn(pillClassName, 'px-2.5 text-muted-foreground'))
                  .children(
                    CheckIcon(h, { className: 'size-3 shrink-0 text-emerald-600' }),
                    h.span.class('truncate').children(model.notice),
                  ),
          )
        : null,
    )
  },
})

type H = Html.H<typeof CardsMessage.Type>

const pillClassName =
  'pointer-events-auto inline-flex h-8 max-w-full min-w-0 items-center gap-1.5 rounded-full border border-border bg-card text-[13px] shadow-[var(--shadow-card)] md:h-6 md:text-xs'
const pillButtonClassName = cn(
  'inline-flex h-full min-w-0 items-center gap-1.5 rounded-full',
  focusRingClassName,
)
const cardClassName =
  'pointer-events-auto flex max-h-[60dvh] max-w-full min-w-[264px] flex-col self-start gap-3 overflow-y-auto rounded-[18px] border border-border bg-card p-4 shadow-[var(--shadow-popover)] md:rounded-[12px]'

function askPill(h: H, ask: SecretAsk) {
  return h.div
    .key(ask.id)
    .class(cn(pillClassName, 'hover:bg-accent'))
    .children(
      h.button
        .attrs({
          type: 'button',
          'aria-expanded': 'false',
          'aria-label': `${ask.title}, ${ask.fields.length} to fill in`,
        })
        .class(cn(pillButtonClassName, 'px-2.5'))
        .on('click', CardsMessage.Opened({ id: ask.id }))
        .children(
          KeyRoundIcon(h, { className: 'size-3 shrink-0 text-primary' }),
          h.span.class('truncate').children(ask.title),
          h.span
            .class('shrink-0 font-semibold text-primary tabular-nums')
            .children(String(ask.fields.length)),
        ),
    )
}

function sharePill(h: H, share: SecretShare, busy: boolean) {
  return h.div
    .key(share.id)
    .class(pillClassName)
    .children(
      h.button
        .attrs({ type: 'button', 'aria-expanded': 'false' })
        .class(cn(pillButtonClassName, 'pl-2.5'))
        .on('click', CardsMessage.Opened({ id: share.id }))
        .children(
          EyeIcon(h, { className: 'size-3 shrink-0 text-primary' }),
          h.span.class('truncate').children(share.title),
        ),
      h.button
        .attrs({ type: 'button', 'aria-label': `Dismiss ${share.title}` })
        .disabled(busy)
        .class(
          cn(
            'mr-1 grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground md:size-4',
            focusRingClassName,
          ),
        )
        .on('click', CardsMessage.ClickedDismiss({ id: share.id }))
        .children(XIcon(h, { className: 'size-3' })),
    )
}

function cardHeader(
  h: H,
  icon: typeof KeyRoundIcon,
  title: string,
  close: typeof CardsMessage.Type,
) {
  return h.div.class('flex items-center gap-2').children(
    icon(h, { className: 'size-4 shrink-0 text-primary md:size-3.5' }),
    h.h2.class('min-w-0 flex-1 truncate text-[15px] font-semibold md:text-[13px]').children(title),
    h.button
      .attrs({ type: 'button', 'aria-label': `Minimize ${title}` })
      .class(buttonClass({ variant: 'ghost', size: 'icon-xs' }))
      .on('click', close)
      .children(ChevronDownIcon(h, { className: 'size-4 text-muted-foreground' })),
  )
}

function errorLine(h: H, error: string | null) {
  return error === null
    ? null
    : h.p.attrs({ role: 'alert' }).class('text-[13px] text-destructive md:text-xs').children(error)
}

interface CardState {
  readonly drafts: Readonly<Record<string, string>>
  readonly busy: boolean
  readonly error: string | null
}

function dismissButton(h: H, id: string, busy: boolean) {
  return h.button
    .attrs({ type: 'button' })
    .disabled(busy)
    .class(buttonClass({ variant: 'ghost' }))
    .on('click', CardsMessage.ClickedDismiss({ id }))
    .children('Dismiss')
}

function askField(h: H, ask: SecretAsk, field: SecretAsk['fields'][number], state: CardState) {
  const key = draftKey(ask.id, field.name)
  const id = `secret-${key}`
  return h.div
    .key(field.name)
    .class('flex flex-col gap-1.5')
    .children(
      h.label
        .attrs({ for: id })
        .class('text-[13px] font-medium md:text-xs')
        .children(
          field.label || field.name,
          field.optional
            ? h.span.class('ml-1 font-normal text-muted-foreground').children('optional')
            : null,
        ),
      h.input
        .attrs({
          id,
          type: field.hidden ? 'password' : 'text',
          autocomplete: 'off',
          spellcheck: 'false',
          placeholder: field.placeholder,
        })
        .value(state.drafts[key] ?? '')
        .disabled(state.busy)
        .class(inputClass())
        .on('input', ({ value }) => CardsMessage.Typed({ key, value })),
    )
}

function askCard(h: H, ask: SecretAsk, state: CardState) {
  const ready = ask.fields.every(
    field => field.optional || (state.drafts[draftKey(ask.id, field.name)] ?? '') !== '',
  )
  return h.form
    .key(`ask-${ask.id}`)
    .attrs({ 'aria-label': ask.title })
    .class(cn(cardClassName, 'w-[380px]'))
    .on('submit', CardsMessage.Submitted({ id: ask.id }))
    .children(
      cardHeader(h, KeyRoundIcon, ask.title, CardsMessage.Minimized()),
      ask.reason === ''
        ? null
        : h.p.class('text-[14px] text-muted-foreground md:text-[13px]').children(ask.reason),
      ...ask.fields.map(field => askField(h, ask, field, state)),
      errorLine(h, state.error),
      h.div.class('flex items-center gap-2').children(
        ask.url === ''
          ? null
          : h.a
              .attrs({ href: ask.url, target: '_blank', rel: 'noopener noreferrer' })
              .class(buttonClass({ variant: 'outline', className: 'min-w-0' }))
              .children(
                h.span
                  .class('truncate')
                  .children(`Open ${ask.url.slice('https://'.length).split('/')[0]}`),
                ExternalLinkIcon(h, { className: 'size-3 shrink-0' }),
              ),
        h.div.class('flex-1'),
        dismissButton(h, ask.id, state.busy),
        h.button
          .attrs({ type: 'submit' })
          .disabled(state.busy || !ready)
          .class(buttonClass())
          .children(state.busy ? 'Saving…' : 'Save'),
      ),
    )
}

function minutesLeft(expiresAt: number): string {
  const minutes = Math.max(1, Math.ceil((expiresAt - Date.now() / 1000) / 60))
  return minutes === 1 ? '1 minute left' : `${minutes} minutes left`
}

function shareCard(h: H, share: SecretShare, state: CardState) {
  const show = (copy: boolean) =>
    CardsMessage.ClickedShow({ id: share.id, title: share.title, copy })
  return h.div
    .key(`share-${share.id}`)
    .attrs({ role: 'group', 'aria-label': share.title })
    .class(cardClassName)
    .children(
      cardHeader(h, EyeIcon, share.title, CardsMessage.Minimized()),
      h.p
        .class('text-[14px] text-muted-foreground md:text-[13px]')
        .children(`Opens once. ${minutesLeft(share.expiresAt)}.`),
      errorLine(h, state.error),
      h.div.class('flex items-center gap-2').children(
        h.button
          .attrs({ type: 'button' })
          .disabled(state.busy)
          .class(buttonClass())
          .on('click', show(false))
          .children('Show'),
        h.button
          .attrs({ type: 'button' })
          .disabled(state.busy)
          .class(buttonClass({ variant: 'outline' }))
          .on('click', show(true))
          .children('Copy'),
        h.div.class('flex-1'),
        dismissButton(h, share.id, state.busy),
      ),
    )
}

function valueCard(h: H, shown: typeof Shown.Type, error: string | null) {
  return h.div
    .key(`value-${shown.id}`)
    .attrs({ role: 'group', 'aria-label': shown.title })
    .class(cardClassName)
    .children(
      h.div.class('flex items-center gap-2').children(
        EyeIcon(h, { className: 'size-4 shrink-0 text-primary md:size-3.5' }),
        h.h2
          .class('min-w-0 flex-1 truncate text-[15px] font-semibold md:text-[13px]')
          .children(shown.title),
        h.button
          .attrs({ type: 'button', 'aria-label': 'Close' })
          .class(buttonClass({ variant: 'ghost', size: 'icon-xs' }))
          .on('click', CardsMessage.ClosedValue())
          .children(XIcon(h, { className: 'size-3.5 text-muted-foreground' })),
      ),
      h.div.class('flex items-start gap-2 rounded-[8px] bg-muted p-2.5').children(
        h.code
          .class(
            'min-w-0 flex-1 font-mono text-[13px] leading-6 break-all whitespace-pre-wrap select-all md:text-xs md:leading-6',
          )
          .children(shown.value),
        h.button
          .attrs({ type: 'button' })
          .class(buttonClass({ variant: 'outline', size: 'xs' }))
          .on('click', CardsMessage.ClickedCopy())
          .children(CopyIcon(h, { className: 'size-3' }), 'Copy'),
      ),
      errorLine(h, error),
    )
}
