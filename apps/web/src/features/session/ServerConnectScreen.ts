import { getDesktopBridge } from '@blob-1/client/serverUrl'
import { Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { BlobTile } from '~/components/BlobMark'
import { FieldError } from '~/components/layout/Page'
import { buttonClass, inputClass, labelClass } from '~/components/ui/styles'

export const ServerConnectEvents = UiSchema.TaggedEnum({
  Connected: {},
  Cancelled: {},
})

const ServerConnectMessage = UiSchema.TaggedEnum({
  UpdatedUrl: { value: Schema.String },
  Submitted: {},
  Succeeded: {},
  Failed: { error: Schema.String },
  ClickedCancel: {},
})

const ConnectServerCommand = Command.make(
  'session/ConnectServer',
  { args: { url: Schema.String } },
  ({ url }) => {
    const desktop = getDesktopBridge()
    if (!desktop) {
      return Effect.succeed(ServerConnectMessage.Failed({ error: 'Desktop bridge unavailable.' }))
    }
    return Effect.tryPromise({
      try: () => desktop.connectServer(url),
      catch: () => 'Failed to connect to server.',
    }).pipe(
      Effect.match({
        onSuccess: result =>
          result.ok
            ? ServerConnectMessage.Succeeded()
            : ServerConnectMessage.Failed({ error: result.error }),
        onFailure: error => ServerConnectMessage.Failed({ error }),
      }),
    )
  },
)

export const ServerConnectScreen = Html.component({
  name: 'ServerConnectScreen',
  props: Schema.Struct({
    initialUrl: Schema.String,
    canCancel: Schema.Boolean,
  }),
  model: Schema.Struct({
    url: Schema.String,
    submitting: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: ServerConnectMessage,
  events: ServerConnectEvents,
}).make({
  init: $ =>
    $.set({
      url: $.props.initialUrl,
      submitting: false,
      error: null,
    }),
  update: {
    UpdatedUrl: ($, { value }) => $.evolve({ url: value, error: null }),
    Submitted: $ => {
      const trimmed = $.model.url.trim()
      if (!trimmed) {
        return $.evolve({ error: 'Enter a server URL.' })
      }
      return $.evolve({ submitting: true, error: null }).run(
        ConnectServerCommand.make({ url: trimmed }),
      )
    },
    Succeeded: $ =>
      $.evolve({ submitting: false, error: null }).emit(ServerConnectEvents.Connected()),
    Failed: ($, { error }) => $.evolve({ submitting: false, error }),
    ClickedCancel: $ => $.emit(ServerConnectEvents.Cancelled()),
  },
  view: (h, model) =>
    h.div
      .class(
        'auth-page grid min-h-dvh w-full place-items-center px-4 pt-[max(4rem,env(safe-area-inset-top))] pb-[max(4rem,env(safe-area-inset-bottom))]',
      )
      .children(
        h.div
          .class(
            'flex w-full max-w-[360px] flex-col gap-5 rounded-[14px] border border-border bg-card p-6 shadow-[var(--shadow-dialog)] md:rounded-[12px]',
          )
          .children(
            h.div
              .class('flex flex-col items-center gap-2.5')
              .children(
                BlobTile(h, 'size-9 rounded-[9px] md:size-8 md:rounded-[8px]'),
                h.h1
                  .class(
                    'text-[22px] font-semibold tracking-[-0.015em] text-foreground md:text-[18px] md:font-medium md:tracking-[-0.01em]',
                  )
                  .children('Connect to Blob-1'),
              ),
            h.form
              .class('flex flex-col gap-4')
              .on('submit', ServerConnectMessage.Submitted())
              .children(
                h.div.class('flex flex-col gap-1.5').children(
                  h.label.attrs({ for: 'server-url' }).class(labelClass()).children('Server URL'),
                  h.input
                    .attrs({
                      id: 'server-url',
                      type: 'url',
                      autocomplete: 'url',
                      placeholder: 'https://blob.example.com',
                      readonly: model.submitting ? '' : undefined,
                    })
                    .value(model.url)
                    .class(inputClass())
                    .on('input', ({ value }) => ServerConnectMessage.UpdatedUrl({ value })),
                ),
                model.error ? FieldError(h, model.error) : null,
                h.div.class('flex flex-col gap-2').children(
                  h.button
                    .attrs({ type: 'submit' })
                    .disabled(model.submitting || !model.url.trim())
                    .class(buttonClass())
                    .children(model.submitting ? 'Connecting…' : 'Connect'),
                  h.props.canCancel
                    ? h.button
                        .attrs({ type: 'button' })
                        .disabled(model.submitting)
                        .class(buttonClass({ variant: 'ghost' }))
                        .on('click', ServerConnectMessage.ClickedCancel())
                        .children('Cancel')
                    : null,
                ),
              ),
          ),
      ),
})
