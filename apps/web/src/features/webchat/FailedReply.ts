import { Api } from '@blob-1/client/api'
import { ChatMessage } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ChevronDownIcon, ChevronRightIcon } from '~/components/icons'
import { focusRingClassName } from '~/components/layout/Page'
import { ChatHistoryQuery, ChatThreadQuery, ChatUnreadQuery } from '~/lib/queries'
import { cn } from '~/lib/utils'

/** The kind of a failed reply, or nothing for an ordinary message. */
export function failureKind(message: ChatMessage): string | undefined {
  if (message.failure !== undefined) return message.failure
  // Failures stored before the server marked them carry its model client's name.
  if (!message.bot) return undefined
  if (!/^Error: (OpenAiClient|OpenAiLanguageModel)\./.test(message.text)) return undefined
  const lower = message.text.toLowerCase()
  if (lower.includes('overloaded')) return 'overloaded'
  return lower.includes('transporterror') ? 'unreachable' : 'other'
}

function reason(kind: string, text: string): string {
  switch (kind) {
    case 'overloaded':
      return 'Model provider is overloaded'
    case 'unreachable':
      return "Can't reach the model provider"
    case 'rate_limit':
      return 'Rate limit reached'
    case 'quota':
      return 'Limit reached'
    case 'denied':
      return 'The provider refused the API key'
    default: {
      const said =
        text
          .replace(/^Error: /, '')
          .split('createResponse: ')
          .at(-1) ?? ''
      return said.length > 60 ? `${said.slice(0, 60)}…` : said
    }
  }
}

/** What to send again. */
export const Retry = Schema.Struct({
  text: Schema.String,
  images: Schema.Array(Schema.String),
  threadId: Schema.NullOr(Schema.Int),
})

const FailedMessage = UiSchema.TaggedEnum({
  Toggled: {},
  ClickedRetry: {},
  Settled: {},
})

export class RetryReply extends Command.Service<RetryReply>()('webchat/RetryReply', {
  args: { retry: Retry },
  success: FailedMessage,
  invalidates: () => [ChatHistoryQuery, ChatThreadQuery, ChatUnreadQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ retry: { text, images, threadId } }) =>
        api
          .request('chat.send', threadId === null ? { text, images } : { text, images, threadId })
          .pipe(
            Effect.match({
              onSuccess: () => FailedMessage.Settled(),
              onFailure: () => FailedMessage.Settled(),
            }),
          )
    }),
  )
}

/** A failed turn as one quiet line, which opens to the whole error. */
export const FailedReply = Html.component({
  name: 'FailedReply',
  props: Schema.Struct({
    message: ChatMessage,
    kind: Schema.String,
    time: Schema.String,
    retry: Schema.NullOr(Retry),
  }),
  model: Schema.Struct({ open: Schema.Boolean, sending: Schema.Boolean }),
  message: FailedMessage,
}).make({
  init: () => ({ open: false, sending: false }),
  update: {
    Toggled: $ => $.evolve({ open: open => !open }),
    ClickedRetry: $ => {
      const retry = $.props.retry
      if (retry === null || $.model.sending) return $.model
      return $.evolve({ sending: true }).run(RetryReply.make({ retry }))
    },
    Settled: $ => $.evolve({ sending: false }),
  },
  view: (h, model) =>
    h.div.class('flex max-w-full flex-col gap-1 px-1 text-xs text-muted-foreground').children(
      h.div.class('flex items-center gap-3').children(
        h.button
          .attrs({ type: 'button', 'aria-expanded': model.open ? 'true' : 'false' })
          .class(cn('flex min-w-0 items-center gap-2 rounded py-1', focusRingClassName))
          .on('click', FailedMessage.Toggled())
          .children(
            h.span
              .attrs({ 'aria-hidden': 'true' })
              .class('size-[7px] shrink-0 rounded-full bg-destructive'),
            h.span
              .class('truncate')
              .children(`${reason(h.props.kind, h.props.message.text)} · ${h.props.time}`),
            (model.open ? ChevronDownIcon : ChevronRightIcon)(h, {
              className: 'size-3 shrink-0',
            }),
          ),
        h.props.retry === null
          ? null
          : h.button
              .attrs({ type: 'button' })
              .class(
                cn(
                  'rounded px-2 py-1 font-medium text-foreground hover:bg-accent',
                  focusRingClassName,
                ),
              )
              .disabled(model.sending)
              .on('click', FailedMessage.ClickedRetry())
              .children('Retry'),
      ),
      model.open
        ? h.p.class('max-w-md break-words pl-[15px]').children(h.props.message.text)
        : null,
    ),
})

/** What answering `messages` again would send: the owner's last words, if the list ends in a failure. */
export function retryFor(
  messages: ReadonlyArray<ChatMessage>,
  message: ChatMessage,
  threadId: number | null,
) {
  if (messages.at(-1)?.id !== message.id) return null
  const said = messages.findLast(m => !m.bot)
  if (said === undefined) return null
  return { text: said.text, images: said.images ?? [], threadId }
}
