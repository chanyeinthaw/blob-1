import { Schema } from 'effect'
import type {
  MessengerAttachment,
  MessengerMessage,
  MessengerPerson,
} from '@blob-1/extensions/protocol'

export const DiscordUser = Schema.Struct({
  id: Schema.String,
  username: Schema.String,
  global_name: Schema.optional(Schema.NullOr(Schema.String)),
  bot: Schema.optional(Schema.Boolean),
})
export type DiscordUser = typeof DiscordUser.Type

export const DiscordAttachment = Schema.Struct({
  filename: Schema.String,
  content_type: Schema.optional(Schema.NullOr(Schema.String)),
  size: Schema.optional(Schema.NullOr(Schema.Number)),
  url: Schema.String,
})
export type DiscordAttachment = typeof DiscordAttachment.Type

export const DiscordMessageReference = Schema.Struct({
  message_id: Schema.optional(Schema.String),
  channel_id: Schema.optional(Schema.String),
  guild_id: Schema.optional(Schema.String),
})

const embed = Schema.Struct({
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  fields: Schema.optional(
    Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
  ),
})

export const DiscordReferencedMessage = Schema.Struct({
  id: Schema.String,
  channel_id: Schema.String,
  author: DiscordUser,
  content: Schema.String,
  embeds: Schema.optional(Schema.Array(embed)),
  webhook_id: Schema.optional(Schema.String),
  timestamp: Schema.String,
  attachments: Schema.optional(Schema.Array(DiscordAttachment)),
})

export const DiscordMessage = Schema.Struct({
  id: Schema.String,
  channel_id: Schema.String,
  guild_id: Schema.optional(Schema.String),
  type: Schema.optional(Schema.Number),
  author: DiscordUser,
  content: Schema.String,
  embeds: Schema.optional(Schema.Array(embed)),
  webhook_id: Schema.optional(Schema.String),
  timestamp: Schema.String,
  mentions: Schema.optional(Schema.Array(DiscordUser)),
  attachments: Schema.optional(Schema.Array(DiscordAttachment)),
  message_reference: Schema.optional(DiscordMessageReference),
  referenced_message: Schema.optional(Schema.NullOr(DiscordReferencedMessage)),
})
export type DiscordMessage = typeof DiscordMessage.Type

export const DiscordChannel = Schema.Struct({
  id: Schema.String,
  type: Schema.Number,
  guild_id: Schema.optional(Schema.String),
  name: Schema.optional(Schema.NullOr(Schema.String)),
  parent_id: Schema.optional(Schema.NullOr(Schema.String)),
})
export type DiscordChannel = typeof DiscordChannel.Type

export const DiscordGuild = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
})
export type DiscordGuild = typeof DiscordGuild.Type

export const DiscordMember = Schema.Struct({
  user: Schema.optional(DiscordUser),
  nick: Schema.optional(Schema.NullOr(Schema.String)),
})
export type DiscordMember = typeof DiscordMember.Type

export const DiscordActiveThreads = Schema.Struct({
  threads: Schema.Array(DiscordChannel),
})

export const isThreadType = (channelType: number) =>
  channelType === 10 || channelType === 11 || channelType === 12

export const isTextChannelType = (channelType: number) =>
  channelType === 0 || channelType === 5 || channelType === 15 || isThreadType(channelType)

export const isConversationMessage = (messageType: number | undefined) =>
  messageType === undefined || messageType === 0 || messageType === 19

export const displayName = (user: DiscordUser) => user.global_name || user.username

export const toPerson = (user: DiscordUser): typeof MessengerPerson.Type =>
  user.bot
    ? { id: user.id, name: displayName(user), bot: true }
    : { id: user.id, name: displayName(user) }

export const toAttachments = (
  files: readonly DiscordAttachment[] | undefined,
): (typeof MessengerAttachment.Type)[] =>
  (files ?? []).map(file => ({
    name: file.filename,
    content_type: file.content_type ?? null,
    size: file.size ?? null,
    url: file.url,
  }))

export const messageText = (msg: typeof DiscordReferencedMessage.Type) => {
  if (!msg.author.bot && !msg.webhook_id) return msg.content
  const details =
    msg.embeds?.flatMap(e => [
      e.title,
      e.description,
      e.url,
      ...(e.fields ?? []).map(f => f.name + ': ' + f.value),
    ]) ?? []
  return [msg.content, ...details].filter(Boolean).join('\n')
}

export const messageAuthor = (msg: typeof DiscordReferencedMessage.Type) =>
  toPerson(msg.webhook_id ? { ...msg.author, bot: true } : msg.author)

export const toMessengerMessage = (msg: DiscordMessage): typeof MessengerMessage.Type => {
  const message: typeof MessengerMessage.Type = {
    message: msg.id,
    author: messageAuthor(msg),
    text: messageText(msg),
    date: msg.timestamp,
    attachments: toAttachments(msg.attachments),
  }
  const replyTo = msg.message_reference?.message_id ?? msg.referenced_message?.id
  const referenced = replyTo ? { ...message, replyTo } : message
  if (msg.referenced_message) {
    return {
      ...referenced,
      quote: {
        message: msg.referenced_message.id,
        author: messageAuthor(msg.referenced_message),
        text: messageText(msg.referenced_message),
        attachments: toAttachments(msg.referenced_message.attachments),
      },
    }
  }
  return referenced
}

export const snowflakeBigInt = (id: string) => {
  try {
    return BigInt(id)
  } catch {
    return 0n
  }
}

export interface ParsedDiscordUrl {
  readonly guildId: string | null
  readonly channelId: string
  readonly messageId: string | null
}

export const parseDiscordUrl = (raw: string): ParsedDiscordUrl | null => {
  const url = URL.parse(raw)
  if (!url) return null
  if (!['discord.com', 'ptb.discord.com', 'canary.discord.com'].includes(url.hostname)) return null
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts[0] !== 'channels' || parts.length < 3) return null
  const guild = parts[1]
  const channelId = parts[2]
  const messageId = parts[3] ?? null
  if (!channelId || !/^\d+$/.test(channelId)) return null
  if (messageId !== null && !/^\d+$/.test(messageId)) return null
  return {
    guildId: guild === '@me' ? null : (guild ?? null),
    channelId,
    messageId,
  }
}
