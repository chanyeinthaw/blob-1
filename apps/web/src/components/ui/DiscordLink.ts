import { Api } from '@blob-1/client/api'
import { Effect, Schema, Stream } from 'effect'
import { Command, Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { MessageSquareIcon } from '~/components/icons'

const ADDRESS = /^https:\/\/(?:ptb\.|canary\.)?discord\.com\/channels\/(\d+)\/(\d+)/

/** The server and channel a Discord address names. */
export function discordIds(url: string) {
  const match = ADDRESS.exec(url)
  if (match === null) return undefined
  return { guildId: match[1] ?? '', channelId: match[2] ?? '' }
}

const Found = Schema.Struct({
  server: Schema.optional(Schema.String),
  icon: Schema.optional(Schema.String),
  channel: Schema.optional(Schema.String),
  thread: Schema.optional(Schema.Boolean),
})

const DiscordLinkMessage = UiSchema.TaggedEnum({
  Appeared: {},
  Looked: { found: Found },
})

export class LookUpDiscordLink extends Command.Service<LookUpDiscordLink>()(
  'ui/LookUpDiscordLink',
  {
    args: { guildId: Schema.String, channelId: Schema.String },
    success: DiscordLinkMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ids =>
        api.request('discord.link', ids).pipe(
          Effect.match({
            onSuccess: found => DiscordLinkMessage.Looked({ found }),
            onFailure: () => DiscordLinkMessage.Looked({ found: {} }),
          }),
        )
    }),
  )
}

// Rendered Markdown holds no queries, so the chip asks for itself once it is on the page.
const AnnounceLink = Mount.makeStream('AnnounceDiscordLink', {}, () =>
  Stream.succeed(DiscordLinkMessage.Appeared()),
)

/**
 * A bare Discord address drawn as Discord draws it: the server's icon and name, the channel, and a
 * bubble when it leads into a thread. One the bot cannot see stays a plain link.
 */
export const DiscordLink = Html.component({
  name: 'DiscordLink',
  props: Schema.Struct({ url: Schema.String, guildId: Schema.String, channelId: Schema.String }),
  model: Schema.Struct({ found: Schema.NullOr(Found) }),
  message: DiscordLinkMessage,
}).make({
  init: () => ({ found: null }),
  update: {
    Appeared: $ =>
      $.run(LookUpDiscordLink.make({ guildId: $.props.guildId, channelId: $.props.channelId })),
    Looked: ($, { found }) => $.evolve({ found }),
  },
  view: (h, model) => {
    const found = model.found
    const anchor = h.a
      .attrs({ href: h.props.url, target: '_blank', rel: 'noopener noreferrer' })
      .onMount(AnnounceLink())
    if (found === null || found.server === undefined) return anchor.children(h.props.url)
    return anchor
      .class(
        'inline-flex max-w-full items-center gap-1 rounded-[5px] bg-primary/10 px-1 align-baseline font-medium !no-underline hover:bg-primary/20',
      )
      .children(
        found.icon
          ? h.img
              .attrs({ src: found.icon, alt: '', referrerpolicy: 'no-referrer' })
              .class('size-4 shrink-0 rounded-full')
          : null,
        h.span
          .class('truncate')
          .children(`${found.server} › ${found.channel ?? ''}${found.thread ? ' ›' : ''}`),
        found.thread ? MessageSquareIcon(h, { className: 'size-3.5 shrink-0' }) : null,
      )
  },
})
