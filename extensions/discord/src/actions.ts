import { Effect, Ref, Schema } from 'effect'
import { Extension, extensionError, tool } from '@blob-1/extensions/sdk'
import type { DiscordApi } from './api.ts'
import type { ConfigStore } from './config.ts'
import { isThreadType, parseDiscordUrl } from './types.ts'

const resolve = Effect.fn('Discord.resolve')(function* (token: string) {
  const link = parseDiscordUrl(token)
  if (link) return { channel: link.channelId, message: link.messageId }
  const { place, message } = yield* (yield* Extension).messenger.resolve(token)
  return { channel: place.thread ?? place.channel, message }
})
export const discordActions = (api: DiscordApi, config: ConfigStore) => [
  tool({
    name: 'react',
    scope: 'chat',
    description:
      'Add or remove your Discord reaction. Supply an m-token or Discord message URL in reply and a Unicode emoji or name:id.',
    input: Schema.Struct({
      reply: Schema.NonEmptyString,
      emoji: Schema.NonEmptyString,
      remove: Schema.optional(Schema.Boolean),
    }),
    handler: Effect.fn('Discord.react')(function* ({ reply, emoji, remove }) {
      const { channel, message } = yield* resolve(reply)
      if (!message) return yield* extensionError('Expected a message')
      yield* api.react(channel, message, emoji, remove === true)
      return 'ok'
    }),
  }),
  tool({
    name: 'rename_thread',
    scope: 'chat',
    description:
      'Rename a Discord thread. Target a thread d-token, m-token or URL, including the starter message.',
    input: Schema.Struct({ target: Schema.NonEmptyString, name: Schema.NonEmptyString }),
    handler: Effect.fn('Discord.renameThread')(function* ({ target, name }) {
      if (!name.trim() || name.length > 100)
        return yield* extensionError('Expected a name of 1–100 characters')
      const { channel, message } = yield* resolve(target)
      const current = yield* api.getChannel(channel)
      const thread = isThreadType(current.type)
        ? current
        : message
          ? yield* api.getChannel(message)
          : null
      if (!thread || !isThreadType(thread.type)) return yield* extensionError('Expected a thread')
      yield* api.renameChannel(thread.id, name)
      return 'ok'
    }),
  }),
  tool({
    name: 'delete_self_message',
    scope: 'chat',
    description:
      'Delete only this bot’s own Discord message. Supply its message URL or a conversation d-token and native message ID from history.',
    input: Schema.Struct({
      target: Schema.NonEmptyString,
      message: Schema.optional(Schema.String),
    }),
    handler: Effect.fn('Discord.deleteSelf')(function* ({ target, message }) {
      const result = yield* resolve(target)
      const id = result.message ?? message
      if (!id || !/^\d+$/.test(id)) return yield* extensionError('Expected a Discord message ID')
      const conn = yield* Ref.get(config.connection)
      const original = yield* api.getMessage(result.channel, id)
      if (conn.status !== 'online' || original.author.id !== conn.botId)
        return yield* extensionError('Can only delete this bot’s own messages')
      yield* api.deleteMessage(result.channel, id)
      return 'ok'
    }),
  }),
]
