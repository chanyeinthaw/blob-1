import { Schema, type Effect } from 'effect'

import type { Attachment, ChannelInfo, Person, Place } from '../agent/protocol/index.ts'

export class DiscordTransportError extends Schema.TaggedError<
  DiscordTransportError,
  { readonly brand: unique symbol }
>()('DiscordTransportError', {
  message: Schema.String,
  status: Schema.optionalKey(Schema.Natural),
  code: Schema.optionalKey(Schema.Natural),
}) {}

export class DiscordPluginError extends Schema.TaggedError<
  DiscordPluginError,
  { readonly brand: unique symbol }
>()('DiscordPluginError', { message: Schema.String }) {}

export interface DiscordChannel {
  readonly id: string
  readonly guildId: string | null
  readonly name: string
  readonly parentId: string | null
  readonly kind: 'text' | 'announcement' | 'thread' | 'dm' | 'other'
  readonly messageCount: number | null
}

export interface DiscordGuild {
  readonly id: string
  readonly name: string
}

export interface DiscordMessage {
  readonly id: string
  readonly channelId: string
  readonly guildId: string | null
  readonly author: Person
  readonly text: string
  readonly date: string
  readonly kind: 'regular' | 'reply' | 'system'
  readonly attachments: ReadonlyArray<Attachment>
  readonly mentions: ReadonlyArray<Person>
  readonly referencedMessage: {
    readonly id: string
    readonly author: Person
    readonly text: string
    readonly attachments: ReadonlyArray<Attachment>
  } | null
  readonly reference: {
    readonly channelId: string | null
    readonly messageId: string | null
  } | null
}

export interface DiscordEvents {
  readonly ready: (bot: Person) => void
  readonly guild: (guild: DiscordGuild, channels: ReadonlyArray<DiscordChannel>) => void
  readonly channel: (channel: DiscordChannel) => void
  readonly invalidateChannel: (channelId: string) => void
  readonly removeChannel: (channelId: string) => void
  readonly message: (message: DiscordMessage) => void
  readonly fatal: (message: string) => void
}

interface SendFile {
  readonly name: string
  readonly data: string
}

export interface SendMessageInput {
  readonly channelId: string
  readonly text: string
  readonly mention: ReadonlyArray<string>
  readonly replyTo: string | null
  readonly repliedUser: boolean
  readonly files: ReadonlyArray<SendFile>
}

export interface GuildDirectory {
  readonly guilds: ReadonlyArray<DiscordGuild>
  readonly channels: ReadonlyArray<ChannelInfo>
  readonly people: ReadonlyArray<Person>
}

export interface DiscordTransport {
  readonly start: (events: DiscordEvents) => Effect.Effect<void, DiscordTransportError>
  readonly close: Effect.Effect<void>
  readonly fetchChannel: (channelId: string) => Effect.Effect<DiscordChannel, DiscordTransportError>
  readonly fetchMessage: (
    channelId: string,
    messageId: string,
  ) => Effect.Effect<DiscordMessage, DiscordTransportError>
  readonly fetchMessages: (
    channelId: string,
    before: string | null,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<DiscordMessage>, DiscordTransportError>
  readonly sendMessage: (input: SendMessageInput) => Effect.Effect<void, DiscordTransportError>
  readonly createThreadFromMessage: (
    parentId: string,
    messageId: string,
    name: string,
  ) => Effect.Effect<boolean, DiscordTransportError>
  readonly createReaction: (
    channelId: string,
    messageId: string,
    emoji: string,
  ) => Effect.Effect<void, DiscordTransportError>
  readonly deleteReaction: (
    channelId: string,
    messageId: string,
    emoji: string,
  ) => Effect.Effect<void, DiscordTransportError>
  readonly typing: (channelId: string) => Effect.Effect<void, DiscordTransportError>
  readonly renameThread: (
    threadId: string,
    name: string,
  ) => Effect.Effect<void, DiscordTransportError>
  readonly createDirectChannel: (
    userId: string,
  ) => Effect.Effect<DiscordChannel, DiscordTransportError>
  readonly fetchDirectory: () => Effect.Effect<GuildDirectory, DiscordTransportError>
  readonly searchGuildMembers: (
    query: string,
  ) => Effect.Effect<ReadonlyArray<Person>, DiscordTransportError>
}

const decimalSnowflake = /^\d+$/u

export const compareSnowflakes = (left: string, right: string) => {
  const leftValid = decimalSnowflake.test(left)
  const rightValid = decimalSnowflake.test(right)
  if (leftValid && rightValid) {
    const leftBig = BigInt(left)
    const rightBig = BigInt(right)
    return leftBig < rightBig ? -1 : leftBig > rightBig ? 1 : 0
  }
  if (leftValid) return -1
  if (rightValid) return 1
  return left.localeCompare(right)
}

export const placeKey = (place: Place) => `${place.channel}/${place.thread ?? ''}`

export const channelIdOf = (place: Place) => place.thread ?? place.channel
