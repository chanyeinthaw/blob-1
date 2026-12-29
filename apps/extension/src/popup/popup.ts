import { Effect, Layer, Option, Schema, Stream } from 'effect'
import { Command, Subscription, UiSchema } from 'effect/ui'
import { BrowserHost, Html } from 'effect/ui/html'
import { PopupAsk, View } from '../wire.ts'

const PopupMessage = UiSchema.TaggedEnum({
  Asked: { what: PopupAsk },
  Answered: { view: Schema.NullOr(View) },
  Typed: { value: Schema.String },
  Submitted: {},
})

const decode = Schema.decodeUnknownOption(View)

/** Nothing comes back while Chrome is still starting the background. */
const Ask = Command.make('popup/Ask', { args: { what: PopupAsk } }, ({ what }) =>
  Effect.tryPromise(() => chrome.runtime.sendMessage(what)).pipe(
    Effect.option,
    Effect.map(reply =>
      PopupMessage.Answered({ view: Option.getOrNull(Option.flatMap(reply, decode)) }),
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

const state = (h: H, text: string, dot: 'good' | 'bad') =>
  h.span.class('state').children(h.span.attrs({ 'aria-hidden': 'true' }).class(`dot ${dot}`), text)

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
  model: Schema.Struct({ view: Schema.NullOr(View), link: Schema.String }),
  message: PopupMessage,
}).make({
  init: $ => $.set({ view: null, link: '' }).run(Ask.make({ what: { ask: 'look' } })),
  subscriptions: () => [
    Subscription.make(
      'look',
      Stream.tick('1 second').pipe(Stream.as(PopupMessage.Asked({ what: { ask: 'look' } }))),
    ),
  ],
  update: {
    Asked: ($, { what }) => $.run(Ask.make({ what })),
    Answered: ($, { view }) => (view === null ? $.model : $.evolve({ view })),
    Typed: ($, { value }) => $.evolve({ link: value }),
    Submitted: $ => $.run(Ask.make({ what: { ask: 'pair', link: $.model.link } })),
  },
  view: (h, { view, link }) => {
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
      isPaired ? h.div.class('empty').children(button(h, 'Open Slack', '', { ask: 'open' })) : null,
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
