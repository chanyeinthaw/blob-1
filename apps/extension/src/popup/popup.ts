import type { AccountStatus } from '@blob-1/contracts/bridge'
import { Effect, Layer, Option, Schema, Stream } from 'effect'
import { Command, Subscription, UiSchema } from 'effect/ui'
import { BrowserHost, Html } from 'effect/ui/html'
import { PopupAsk, View } from '../core/frames.ts'

type Service = View['services'][number]
type Account = Service['accounts'][number]

const PopupMessage = UiSchema.TaggedEnum({
  Asked: { what: PopupAsk },
  Answered: { view: Schema.NullOr(View), now: Schema.Finite },
  Typed: { value: Schema.String },
  Submitted: {},
})

const decode = Schema.decodeUnknownOption(View)

/** Nothing comes back while Chrome is still starting the background. */
const Ask = Command.make('popup/Ask', { args: { what: PopupAsk } }, ({ what }) =>
  Effect.tryPromise(() => chrome.runtime.sendMessage(what)).pipe(
    Effect.option,
    Effect.map(reply =>
      PopupMessage.Answered({
        view: Option.getOrNull(Option.flatMap(reply, decode)),
        now: Date.now(),
      }),
    ),
  ),
)

type H = Html.H<typeof PopupMessage.Type>

const button = (h: H, label: string, className: string, what: PopupAsk) =>
  h.button
    .attrs({ type: 'button' })
    .class(className)
    .on('click', PopupMessage.Asked({ what }))
    .children(label)

const state = (h: H, text: string, dot: 'good' | 'bad' | null) =>
  h.span
    .class('state')
    .children(
      dot === null ? null : h.span.attrs({ 'aria-hidden': 'true' }).class(`dot ${dot}`),
      text,
    )

function ago(at: number, now: number) {
  if (at === 0) return ''
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return ' · now'
  return minutes < 60 ? ` · ${minutes} min ago` : ` · ${Math.floor(minutes / 60)} h ago`
}

const PROBLEMS = {
  'signed-out': ['Signed out', 'Sign In'],
  'no-tab': ['No open tab', 'Open'],
  silent: ['Hears nothing', 'Reload'],
} as const satisfies Record<Exclude<AccountStatus, 'live'>, readonly [text: string, fix: string]>

function accountRow(h: H, service: string, account: Account, now: number) {
  const { id, name, on, status } = account
  const problem = on && status !== 'live' ? PROBLEMS[status] : null
  return h.div
    .key(id)
    .class('account')
    .children(
      h.div
        .class('grow')
        .children(
          h.div.class('name').children(name),
          problem === null
            ? state(h, on ? `Live${ago(account.lastAt, now)}` : 'Off', null)
            : state(h, problem[0], 'bad'),
        ),
      problem === null
        ? null
        : button(h, problem[1], '', {
            ask: 'open',
            service,
            account: id.slice(service.length + 1),
          }),
      h.button
        .attrs({
          type: 'button',
          role: 'switch',
          'aria-checked': on ? 'true' : 'false',
          'aria-label': name,
        })
        .class('switch')
        .on('click', PopupMessage.Asked({ what: { ask: 'set', account: id, on: !on } })),
    )
}

const serviceRows = (h: H, service: Service, now: number) =>
  h.section
    .key(service.id)
    .children(
      h.h2.children(service.name),
      service.accounts.length === 0
        ? h.div
            .class('empty')
            .children(button(h, `Open ${service.name}`, '', { ask: 'open', service: service.id }))
        : service.accounts.map(account => accountRow(h, service.id, account, now)),
    )

const problemLine = (h: H, error: string | null) =>
  error === null ? null : h.p.attrs({ role: 'alert' }).class('error').children(error)

const pairing = (h: H, view: View, link: string) =>
  h.form.on('submit', PopupMessage.Submitted()).children(
    h.label.attrs({ for: 'link' }).children('Pairing link'),
    h.input
      .attrs({ id: 'link', type: 'text', placeholder: 'https://…/pair#…', autocomplete: 'off' })
      .value(link)
      .on('input', ({ value }) => PopupMessage.Typed({ value })),
    problemLine(h, view.error),
    h.button.attrs({ type: 'submit' }).disabled(view.isPairing).class('primary').children('Pair'),
  )

const Popup = Html.component({
  name: 'Popup',
  model: Schema.Struct({ view: Schema.NullOr(View), now: Schema.Finite, link: Schema.String }),
  message: PopupMessage,
}).make({
  init: $ => $.set({ view: null, now: 0, link: '' }).run(Ask.make({ what: { ask: 'look' } })),
  subscriptions: () => [
    Subscription.make(
      'look',
      Stream.tick('1 second').pipe(Stream.as(PopupMessage.Asked({ what: { ask: 'look' } }))),
    ),
  ],
  update: {
    Asked: ($, { what }) => $.run(Ask.make({ what })),
    Answered: ($, { view, now }) => (view === null ? $.model : $.evolve({ view, now })),
    Typed: ($, { value }) => $.evolve({ link: value }),
    Submitted: $ => $.run(Ask.make({ what: { ask: 'pair', link: $.model.link } })),
  },
  view: (h, { view, now, link }) => {
    if (view === null) return h.main
    const isPaired = view.server !== null
    return h.main.children(
      h.header.children(
        h.img.attrs({ src: 'icon-48.png', width: '20', height: '20', alt: '' }),
        h.span.class('grow').children('Blob-1'),
        isPaired
          ? state(h, view.isConnected ? 'Connected' : 'Offline', view.isConnected ? 'good' : 'bad')
          : null,
      ),
      isPaired ? problemLine(h, view.error) : pairing(h, view, link),
      isPaired ? view.services.map(service => serviceRows(h, service, now)) : null,
      isPaired
        ? h.footer.children(
            h.span.class('name').children(view.server),
            button(h, 'Unpair', 'plain', { ask: 'unpair' }),
          )
        : null,
    )
  },
})

const root = document.querySelector('#root')
if (root !== null) Effect.runFork(Layer.launch(BrowserHost.mount(Popup, {}, root)))
