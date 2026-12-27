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
  copyTo: Schema.NullOr(Schema.String),
  allowedUserIds: Schema.Array(Schema.String),
})

/** How a server, a workspace or a channel is watched. */
export const WatchLevel = Schema.Literals(['wake', 'store', 'ignore'])
export type WatchLevel = typeof WatchLevel.Type

const WatchLevels = Schema.Array(Schema.Struct({ id: Schema.String, level: WatchLevel }))

/** How a messenger's bot answers. */
const messengerOptions = {
  answer: Schema.Literals(['auto', 'mention']),
  reply: Schema.Literals(['auto', 'thread', 'inline']),
}

/** What holds for every messenger's channels. Times are in seconds. */
const attentionSettings = {
  watch: Schema.Boolean,
  wakeMentions: Schema.Boolean,
  wakeImportant: Schema.Boolean,
  /** What the owner calls important, in their words. */
  important: Schema.String,
  /** How long a channel is quiet before Blob-1 decides, after a mention and otherwise. */
  mentionPause: Schema.Int,
  pause: Schema.Int,
  /** When it decides in a channel that never goes quiet. */
  longestWait: Schema.Int,
  /** How long a channel gathers messages after it woke Blob-1. */
  cooldown: Schema.Int,
  /** This many messages wait for none of the above. */
  messages: Schema.Int,
}
export const AttentionSettings = Schema.Struct(attentionSettings)
export type AttentionSettings = typeof AttentionSettings.Type

const MessengerPatch = Schema.Struct({
  answer: Schema.optional(messengerOptions.answer),
  reply: Schema.optional(messengerOptions.reply),
})

export const DiscordStatus = Schema.Struct({
  ...DiscordSettings.fields,
  ...messengerOptions,
  /** A server that is not listed is `store`, and a channel follows its server. */
  serverLevels: WatchLevels,
  channelLevels: WatchLevels,
  /** Servers where the bot does not answer. */
  silentServers: Schema.Array(Schema.String),
  /** Discord's page that adds the bot to a server, once it is connected. */
  inviteUrl: Schema.NullOr(Schema.String),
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

export const SlackWorkspace = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  mode: Schema.Literals(['socket', 'webhook']),
  connection: Schema.Literals(['connecting', 'online', 'error']),
  error: Schema.NullOr(Schema.String),
  /** Whether Blob-1 reads with the owner's own token. */
  readsAsOwner: Schema.Boolean,
  ownerUserId: Schema.NullOr(Schema.String),
  allowedUserIds: Schema.Array(Schema.String),
  copyTo: Schema.NullOr(Schema.String),
  replies: Schema.Boolean,
  level: WatchLevel,
  /** A channel that is not listed follows its workspace. */
  channelLevels: WatchLevels,
  channels: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  people: Schema.Array(DiscordPerson),
})
export type SlackWorkspace = typeof SlackWorkspace.Type

export const SlackStatus = Schema.Struct({
  ...messengerOptions,
  workspaces: Schema.Array(SlackWorkspace),
})
export type SlackStatus = typeof SlackStatus.Type

/** A Slack app to create. `slack.connect` takes its mode. */
export const SlackApp = Schema.Struct({
  url: Schema.String,
  mode: Schema.Literals(['socket', 'webhook']),
  /** What to send to someone who may install apps. */
  request: Schema.String,
})
export type SlackApp = typeof SlackApp.Type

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
  'discord.setCopyTo': {
    request: Schema.Struct({ copyTo: Schema.NullOr(Schema.String) }),
    reply: DiscordSettings,
  },
  'discord.setAllowlist': {
    request: Schema.Struct({ userIds: Schema.Array(Schema.String) }),
    reply: DiscordSettings,
  },
  'discord.set': {
    request: MessengerPatch,
    reply: OkReply,
  },
  'discord.setReplies': {
    request: Schema.Struct({ serverId: Schema.String, replies: Schema.Boolean }),
    reply: OkReply,
  },
  'discord.setLevel': {
    request: Schema.Struct({
      serverId: Schema.NullOr(Schema.String),
      channelId: Schema.NullOr(Schema.String),
      level: Schema.NullOr(WatchLevel),
    }),
    reply: OkReply,
  },
  'attention.get': { request: Schema.Struct({}), reply: AttentionSettings },
  'attention.set': {
    request: Schema.Struct({
      watch: Schema.optional(attentionSettings.watch),
      wakeMentions: Schema.optional(attentionSettings.wakeMentions),
      wakeImportant: Schema.optional(attentionSettings.wakeImportant),
      important: Schema.optional(attentionSettings.important),
      mentionPause: Schema.optional(attentionSettings.mentionPause),
      pause: Schema.optional(attentionSettings.pause),
      longestWait: Schema.optional(attentionSettings.longestWait),
      cooldown: Schema.optional(attentionSettings.cooldown),
      messages: Schema.optional(attentionSettings.messages),
    }),
    reply: OkReply,
  },
  'slack.status': {
    request: Schema.Struct({ refresh: Schema.optional(Schema.Boolean) }),
    reply: SlackStatus,
  },
  'slack.prepare': { request: Schema.Struct({ asOwner: Schema.Boolean }), reply: SlackApp },
  'slack.connect': {
    request: Schema.Struct({
      mode: Schema.String,
      botToken: Schema.String,
      userToken: Schema.NullOr(Schema.String),
      /** The app token of a socket, or the signing secret of a webhook. */
      secret: Schema.String,
    }),
    reply: OkReply,
  },
  'slack.remove': { request: Schema.Struct({ id: Schema.String }), reply: OkReply },
  'slack.set': { request: MessengerPatch, reply: OkReply },
  'slack.setWorkspace': {
    request: Schema.Struct({
      id: Schema.String,
      level: Schema.optional(WatchLevel),
      replies: Schema.optional(Schema.Boolean),
      /** Empty for none. */
      copyTo: Schema.optional(Schema.String),
      ownerUserId: Schema.optional(Schema.String),
      allowedUserIds: Schema.optional(Schema.Array(Schema.String)),
    }),
    reply: OkReply,
  },
  'slack.setLevel': {
    request: Schema.Struct({
      id: Schema.String,
      channelId: Schema.String,
      level: Schema.NullOr(WatchLevel),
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
