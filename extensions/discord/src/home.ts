import { Effect, Ref } from 'effect'
import { Extension, extensionError, type HomeMessage } from '@blob-1/extensions/sdk'
import type { DiscordApi } from './api.ts'
import type { ConfigStore } from './config.ts'

export const isHomeChannel = (type: number) => type === 0 || type === 5

export const makeHome = (config: ConfigStore, api: DiscordApi) => {
  const sync = Effect.gen(function* () {
    const ext = yield* Extension
    const { home } = yield* Ref.get(config.ref)
    if (home && (yield* api.getToken)) yield* ext.home.register()
    else yield* ext.home.unregister()
  })

  const set = Effect.fn('Discord.configureHome')(function* (home: string | null) {
    if (home !== null && home !== 'dm') {
      if (!/^\d{15,22}$/.test(home)) return yield* extensionError('Invalid Discord channel ID')
      const channel = yield* api
        .getChannel(home)
        .pipe(Effect.mapError(e => extensionError(e.message)))
      if (!channel.guild_id || !isHomeChannel(channel.type))
        return yield* extensionError('Choose a server text or announcement channel')
    }
    const saved = yield* config.setHome(home)
    yield* sync
    return saved
  })

  const onMessage = Effect.fn('Discord.forwardHome')(function* ({
    text,
    mention = [],
    files,
  }: HomeMessage) {
    const { home, ownerUserId } = yield* Ref.get(config.ref)
    if (!home) return
    let channelId = home
    if (home === 'dm') {
      if (!ownerUserId) return
      const dm = yield* api
        .openDm(ownerUserId)
        .pipe(Effect.mapError(e => extensionError(e.message)))
      channelId = dm.id
    }
    const prefix = mention.map(id => `<@${id}> `).join('')
    const content = text ? prefix + text : prefix.trim()
    yield* api
      .createMessage({ channelId, content, mentionUserIds: mention, files })
      .pipe(Effect.mapError(e => extensionError(e.message)))
  })

  return { sync, set, onMessage }
}
