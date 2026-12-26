import { Api } from '@blob-1/client/api'
import { Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { FieldError } from '~/components/layout/Page'
import { buttonClass, inputClass } from '~/components/ui/styles'
import { ModelsQuery, ProvidersQuery } from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'

const SignInMessage = UiSchema.TaggedEnum({
  Started: {},
  GotPage: { url: Schema.String },
  Typed: { value: Schema.String },
  Submitted: {},
  Succeeded: {},
  Failed: { error: Schema.String },
})

export const ChatGptSignInEvents = UiSchema.TaggedEnum({ Connected: {} })

export class StartChatGpt extends Command.Service<StartChatGpt>()('setup/StartChatGpt', {
  args: { id: Schema.optional(Schema.String) },
  success: SignInMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id }) =>
        api.request('providers.startChatgpt', id === undefined ? {} : { id }).pipe(
          Effect.match({
            onSuccess: ({ url }) => SignInMessage.GotPage({ url }),
            onFailure: err => SignInMessage.Failed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class FinishChatGpt extends Command.Service<FinishChatGpt>()('setup/FinishChatGpt', {
  args: { address: Schema.String },
  success: SignInMessage,
  invalidates: () => [ModelsQuery, ProvidersQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ address }) =>
        api.request('providers.finishChatgpt', { address }).pipe(
          Effect.match({
            onSuccess: () => SignInMessage.Succeeded(),
            onFailure: err => SignInMessage.Failed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

/**
 * Signs in with ChatGPT. OpenAI only comes back to `127.0.0.1` on the owner's computer, where no web page can
 * listen, so the owner pastes the address of the page that did not load.
 */
export const ChatGptSignIn = Html.component({
  name: 'ChatGptSignIn',
  props: Schema.Struct({
    label: Schema.String,
    /** The provider to sign in again. Without one, another account signs in. */
    provider: Schema.optional(Schema.String),
  }),
  model: Schema.Struct({
    url: Schema.NullOr(Schema.String),
    address: Schema.String,
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: SignInMessage,
  events: ChatGptSignInEvents,
}).make({
  init: () => ({ url: null, address: '', busy: false, error: null }),
  update: {
    Started: $ =>
      $.evolve({ busy: true, error: null }).run(
        StartChatGpt.make($.props.provider === undefined ? {} : { id: $.props.provider }),
      ),
    GotPage: ($, { url }) => $.evolve({ busy: false, url, address: '' }),
    Typed: ($, { value }) => $.evolve({ address: value, error: null }),
    Submitted: $ =>
      $.model.busy || $.model.address.trim() === ''
        ? $.model
        : $.evolve({ busy: true, error: null }).run(
            FinishChatGpt.make({ address: $.model.address.trim() }),
          ),
    Succeeded: $ =>
      $.evolve({ busy: false, url: null, address: '' }).emit(ChatGptSignInEvents.Connected()),
    Failed: ($, { error }) => $.evolve({ busy: false, error }),
  },
  view: (h, model) => {
    const error = model.error === null ? null : FieldError(h, model.error)
    if (model.url === null)
      return h.div.class('flex flex-col items-start gap-2').children(
        error,
        h.button
          .attrs({ type: 'button' })
          .disabled(model.busy)
          .class(buttonClass({ size: 'sm' }))
          .on('click', SignInMessage.Started())
          .children(h.props.label),
      )
    return h.form
      .class('flex flex-col items-start gap-3 text-[13px]')
      .on('submit', SignInMessage.Submitted())
      .children(
        h.a
          .attrs({ href: model.url, target: '_blank', rel: 'noreferrer' })
          .class(buttonClass({ size: 'sm' }))
          .children('Open ChatGPT'),
        h.label.class('flex w-full flex-col gap-1.5').children(
          h.span.children(
            'Allow Blob-1 there. The last page will not load: copy its address and paste it here.',
          ),
          h.input
            .attrs({ autocomplete: 'off', placeholder: 'http://127.0.0.1:1455/auth/callback?…' })
            .value(model.address)
            .disabled(model.busy)
            .class(cn(inputClass('font-mono'), 'w-full'))
            .on('input', ({ value }) => SignInMessage.Typed({ value })),
        ),
        error,
        h.div.class('flex gap-2').children(
          h.button
            .attrs({ type: 'submit' })
            .disabled(model.busy || model.address.trim() === '')
            .class(buttonClass({ size: 'sm' }))
            .children(model.busy ? 'Connecting…' : 'Connect'),
          h.button
            .attrs({ type: 'button' })
            .disabled(model.busy)
            .class(buttonClass({ variant: 'ghost', size: 'sm' }))
            .on('click', SignInMessage.Started())
            .children('Start Again'),
        ),
      )
  },
})
