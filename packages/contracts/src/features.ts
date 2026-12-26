import { Schema } from 'effect'
import { EmptyPayload, OkReply } from './shared.ts'

export const DiscordPerson = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  username: Schema.String,
  bot: Schema.Boolean,
})
export type DiscordPerson = typeof DiscordPerson.Type

const DiscordSettings = Schema.Struct({
  ownerUserId: Schema.NullOr(Schema.String),
  home: Schema.NullOr(Schema.String),
  allowedUserIds: Schema.Array(Schema.String),
})

/** How a server or a channel is watched. */
export const DiscordLevel = Schema.Literals(['wake', 'store', 'ignore'])
export type DiscordLevel = typeof DiscordLevel.Type

const DiscordLevels = Schema.Array(Schema.Struct({ id: Schema.String, level: DiscordLevel }))

const discordOptions = {
  watch: Schema.Boolean,
  wakeMentions: Schema.Boolean,
  wakeImportant: Schema.Boolean,
  important: Schema.String,
  checkIns: Schema.Boolean,
  /** `mention` answers only when addressed. */
  answer: Schema.Literals(['auto', 'mention']),
  reply: Schema.Literals(['auto', 'thread', 'inline']),
}

export const DiscordStatus = Schema.Struct({
  ...DiscordSettings.fields,
  ...discordOptions,
  /** A server that is not listed is `store`, and a channel follows its server. */
  serverLevels: DiscordLevels,
  channelLevels: DiscordLevels,
  connection: Schema.Literals(['off', 'connecting', 'online', 'error']),
  botId: Schema.NullOr(Schema.String),
  botName: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  hasToken: Schema.Boolean,
  guilds: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  channels: Schema.Array(
    Schema.Struct({ id: Schema.String, name: Schema.String, guildId: Schema.String }),
  ),
  people: Schema.Array(DiscordPerson),
})
export type DiscordStatus = typeof DiscordStatus.Type

export const Webhook = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  enabled: Schema.Boolean,
  expires: Schema.NullOr(Schema.Finite),
  remaining: Schema.NullOr(Schema.Finite),
  target: Schema.NullOr(Schema.String),
  url: Schema.String,
})
export type Webhook = typeof Webhook.Type

export const SharedItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  url: Schema.String,
  size: Schema.Finite,
  updatedAt: Schema.Finite,
})
export type SharedItem = typeof SharedItem.Type

export const featureRequests = {
  'discord.link': {
    request: Schema.Struct({ guildId: Schema.String, channelId: Schema.String }),
    // Empty when the bot cannot see what the link points at.
    reply: Schema.Struct({
      server: Schema.optional(Schema.String),
      icon: Schema.optional(Schema.String),
      channel: Schema.optional(Schema.String),
      thread: Schema.optional(Schema.Boolean),
    }),
  },
  'discord.status': {
    request: Schema.Struct({ refresh: Schema.optional(Schema.Boolean) }),
    reply: DiscordStatus,
  },
  'discord.setToken': {
    request: Schema.Struct({ token: Schema.NullOr(Schema.String) }),
    reply: OkReply,
  },
  'discord.setOwner': {
    request: Schema.Struct({ userId: Schema.NullOr(Schema.String) }),
    reply: DiscordSettings,
  },
  'discord.setHome': {
    request: Schema.Struct({ home: Schema.NullOr(Schema.String) }),
    reply: DiscordSettings,
  },
  'discord.setAllowlist': {
    request: Schema.Struct({ userIds: Schema.Array(Schema.String) }),
    reply: DiscordSettings,
  },
  'discord.set': {
    request: Schema.Struct({
      watch: Schema.optional(discordOptions.watch),
      wakeMentions: Schema.optional(discordOptions.wakeMentions),
      wakeImportant: Schema.optional(discordOptions.wakeImportant),
      important: Schema.optional(discordOptions.important),
      checkIns: Schema.optional(discordOptions.checkIns),
      answer: Schema.optional(discordOptions.answer),
      reply: Schema.optional(discordOptions.reply),
    }),
    reply: OkReply,
  },
  'discord.setLevel': {
    request: Schema.Struct({
      serverId: Schema.NullOr(Schema.String),
      channelId: Schema.NullOr(Schema.String),
      level: Schema.NullOr(DiscordLevel),
    }),
    reply: OkReply,
  },
  'webhooks.list': {
    request: EmptyPayload,
    reply: Schema.Struct({ webhooks: Schema.Array(Webhook) }),
  },
  'webhooks.create': { request: Schema.Struct({ name: Schema.String }), reply: Webhook },
  'webhooks.setEnabled': {
    request: Schema.Struct({ id: Schema.String, enabled: Schema.Boolean }),
    reply: Webhook,
  },
  'webhooks.remove': { request: Schema.Struct({ id: Schema.String }), reply: OkReply },
  'share.list': {
    request: EmptyPayload,
    reply: Schema.Struct({ items: Schema.Array(SharedItem) }),
  },
  'share.remove': { request: Schema.Struct({ id: Schema.String }), reply: OkReply },
} as const
