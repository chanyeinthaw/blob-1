import { Effect, Ref, Schema } from 'effect'
import { Extension, extensionError, type ExtensionError } from '@blob-1/extensions/sdk'

export const DiscordConfig = Schema.Struct({
  ownerUserId: Schema.NullOr(Schema.String),
  home: Schema.NullOr(Schema.String),
  allowedUserIds: Schema.Array(Schema.String),
})
export type DiscordConfig = typeof DiscordConfig.Type

export const defaultConfig: DiscordConfig = {
  ownerUserId: null,
  home: null,
  allowedUserIds: [],
}

export type ConnectionState =
  | { readonly status: 'off' }
  | { readonly status: 'connecting' }
  | { readonly status: 'online'; readonly botId: string; readonly botName: string }
  | { readonly status: 'error'; readonly message: string }

const configKey = 'discord:config'
const decodeConfigJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      ...DiscordConfig.fields,
      home: Schema.optional(DiscordConfig.fields.home),
    }),
  ),
)

const normalizeId = (raw: string | null | undefined) => {
  const trimmed = raw?.trim() ?? ''
  return /^\d{15,22}$/.test(trimmed) ? trimmed : null
}

export const normalizeAllowlist = (ids: readonly string[]) => {
  const unique = new Set<string>()
  for (const raw of ids) {
    const valid = normalizeId(raw)
    if (valid) unique.add(valid)
  }
  return [...unique]
}

export const isAllowedUser = (config: DiscordConfig, userId: string) =>
  config.ownerUserId === userId || config.allowedUserIds.includes(userId)

export interface ConfigStore {
  readonly ref: Ref.Ref<DiscordConfig>
  readonly connection: Ref.Ref<ConnectionState>
  readonly load: Effect.Effect<DiscordConfig, never, Extension>
  readonly setHome: (home: string | null) => Effect.Effect<DiscordConfig, ExtensionError, Extension>
  readonly setOwner: (
    ownerUserId: string | null,
  ) => Effect.Effect<DiscordConfig, ExtensionError, Extension>
  readonly setAllowlist: (
    allowedUserIds: readonly string[],
  ) => Effect.Effect<DiscordConfig, ExtensionError, Extension>
}

export const makeConfigStore = Effect.gen(function* () {
  const ref = yield* Ref.make<DiscordConfig>(defaultConfig)
  const connection = yield* Ref.make<ConnectionState>({ status: 'off' })

  const persist = Effect.fn('Discord.persistConfig')(function* (next: DiscordConfig) {
    const ext = yield* Extension
    yield* ext.kv.set(configKey, {
      ownerUserId: next.ownerUserId,
      home: next.home,
      allowedUserIds: [...next.allowedUserIds],
    })
    yield* Ref.set(ref, next)
    return next
  })

  const load = Effect.gen(function* () {
    const ext = yield* Extension
    const raw = yield* ext.kv.get(configKey).pipe(Effect.orElseSucceed(() => null))
    if (!raw) return defaultConfig
    const decoded = yield* decodeConfigJson(raw).pipe(Effect.orElseSucceed(() => defaultConfig))
    const ownerUserId = normalizeId(decoded.ownerUserId)
    const clean: DiscordConfig = {
      ownerUserId,
      home: decoded.home === 'dm' && ownerUserId ? 'dm' : normalizeId(decoded.home),
      allowedUserIds: normalizeAllowlist(decoded.allowedUserIds),
    }
    yield* Ref.set(ref, clean)
    return clean
  })

  const setOwner = Effect.fn('Discord.setOwner')(function* (ownerUserId: string | null) {
    const trimmed = ownerUserId?.trim() ?? ''
    if (trimmed && !normalizeId(trimmed))
      return yield* extensionError('Discord user ID must be a 15-22 digit snowflake')
    const current = yield* Ref.get(ref)
    return yield* persist({
      ...current,
      ownerUserId: trimmed || null,
      home: current.home === 'dm' && current.ownerUserId !== trimmed ? null : current.home,
    })
  })

  const setHome = Effect.fn('Discord.setHome')(function* (home: string | null) {
    const current = yield* Ref.get(ref)
    if (home === 'dm' && !current.ownerUserId)
      return yield* extensionError('Set your Discord account first')
    return yield* persist({ ...current, home })
  })

  const setAllowlist = Effect.fn('Discord.setAllowlist')(function* (
    allowedUserIds: readonly string[],
  ) {
    for (const raw of allowedUserIds) {
      if (raw.trim() && !normalizeId(raw))
        return yield* extensionError('Invalid Discord user ID (expected 15-22 digits): ' + raw)
    }
    const current = yield* Ref.get(ref)
    return yield* persist({
      ...current,
      allowedUserIds: normalizeAllowlist(allowedUserIds),
    })
  })

  return { ref, connection, load, setOwner, setHome, setAllowlist } satisfies ConfigStore
})
