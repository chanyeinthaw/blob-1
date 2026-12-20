import { serverUrl } from '@blob-1/client/serverUrl'
import { Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { KeyRoundIcon } from '~/components/icons'
import { buttonClass, inputClass } from '~/components/ui/styles'

const StatusSchema = Schema.Literals(['checking', 'open', 'saving', 'saved', 'closed', 'failed'])

const SecretFormMessage = UiSchema.TaggedEnum({
  Checked: { status: StatusSchema },
  UpdatedValue: { value: Schema.String },
  Submitted: {},
  Saved: { status: StatusSchema },
})

const CheckSecretRequest = Command.make(
  'webchat/CheckSecretRequest',
  { args: { url: Schema.String } },
  ({ url }) =>
    Effect.tryPromise({
      try: signal => fetch(url, { signal }),
      catch: () => null,
    }).pipe(
      Effect.match({
        onSuccess: res => SecretFormMessage.Checked({ status: res.ok ? 'open' : 'closed' }),
        onFailure: () => SecretFormMessage.Checked({ status: 'failed' }),
      }),
    ),
)

const SubmitSecretRequest = Command.make(
  'webchat/SubmitSecretRequest',
  { args: { url: Schema.String, value: Schema.String } },
  ({ url, value }) =>
    Effect.tryPromise({
      try: signal =>
        fetch(url, {
          method: 'POST',
          body: new URLSearchParams({ value }),
          signal,
        }),
      catch: () => null,
    }).pipe(
      Effect.match({
        onSuccess: res => SecretFormMessage.Saved({ status: res.ok ? 'saved' : 'closed' }),
        onFailure: () => SecretFormMessage.Saved({ status: 'failed' }),
      }),
    ),
)

export const SecretRequestForm = Html.component({
  name: 'SecretRequestForm',
  props: Schema.Struct({
    request: Schema.String,
    name: Schema.String,
    label: Schema.String,
  }),
  model: Schema.Struct({
    status: StatusSchema,
    value: Schema.String,
  }),
  message: SecretFormMessage,
}).make({
  init: $ =>
    $.set({ status: 'checking', value: '' }).run(
      CheckSecretRequest.make({ url: serverUrl('/secret/' + $.props.request) }),
    ),
  update: {
    Checked: ($, { status }) => $.evolve({ status }),
    UpdatedValue: ($, { value }) => $.evolve({ value }),
    Submitted: $ =>
      $.evolve({ status: 'saving' }).run(
        SubmitSecretRequest.make({
          url: serverUrl('/secret/' + $.props.request),
          value: $.model.value,
        }),
      ),
    Saved: ($, { status }) => $.set({ status, value: '' }),
  },
  view: (h, model) => {
    const editable =
      model.status === 'open' || model.status === 'saving' || model.status === 'failed'
    const title = h.props.label || h.props.name
    return h.form
      .class('flex min-w-[min(280px,60vw)] flex-col gap-2')
      .on('submit', SecretFormMessage.Submitted())
      .children(
        h.div
          .class('flex items-center gap-2 font-semibold')
          .children(
            KeyRoundIcon(h, { className: 'size-4 shrink-0' }),
            h.span.class('flex-1').children(title),
          ),
        editable
          ? h.div.class('flex gap-2').children(
              h.input
                .attrs({
                  type: 'password',
                  autocomplete: 'off',
                  'aria-label': title,
                })
                .value(model.value)
                .disabled(model.status === 'saving')
                .class(inputClass())
                .on('input', ({ value }) => SecretFormMessage.UpdatedValue({ value })),
              h.button
                .attrs({ type: 'submit' })
                .disabled(model.status === 'saving' || !model.value)
                .class(buttonClass())
                .children(model.status === 'saving' ? 'Saving…' : 'Save'),
            )
          : h.span
              .class('text-muted-foreground')
              .children(
                model.status === 'checking'
                  ? 'Loading…'
                  : model.status === 'saved'
                    ? 'Saved'
                    : 'Expired or used',
              ),
        model.status === 'failed'
          ? h.span.class('text-destructive').children('Could not save')
          : null,
      )
  },
})
