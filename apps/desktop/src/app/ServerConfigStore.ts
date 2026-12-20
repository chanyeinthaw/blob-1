import { Context, Effect, FileSystem, Layer, Option, Path, Ref, Schema } from 'effect'

import { ElectronApp } from '../electron/ElectronApp.ts'
import { ElectronSafeStorage } from '../electron/ElectronSafeStorage.ts'
import type { WindowBounds } from '../electron/ElectronWindow.ts'

const WindowBoundsSchema = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  width: Schema.Finite,
  height: Schema.Finite,
})

const DesktopConfigSchema = Schema.Struct({
  serverUrl: Schema.NullOr(Schema.String),
  tokens: Schema.Record(Schema.String, Schema.String),
  bundles: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  bounds: Schema.optional(WindowBoundsSchema),
})

export type DesktopConfig = typeof DesktopConfigSchema.Type

const DesktopConfigJson = Schema.fromJsonString(DesktopConfigSchema)
const decodeConfig = Schema.decodeUnknownOption(DesktopConfigJson)
const encodeConfig = Schema.encodeEffect(DesktopConfigJson)

const EMPTY_CONFIG: DesktopConfig = {
  serverUrl: null,
  tokens: {},
}

export class ServerConfigStore extends Context.Service<
  ServerConfigStore,
  {
    readonly get: Effect.Effect<DesktopConfig>
    readonly getServerUrl: Effect.Effect<string | null>
    readonly setServerUrl: (url: string | null) => Effect.Effect<void>
    readonly getToken: (origin: string) => Effect.Effect<string | null>
    readonly setToken: (origin: string, token: string | null) => Effect.Effect<void>
    readonly getBundleHash: (origin: string) => Effect.Effect<string | null>
    readonly setBundleHash: (origin: string, hash: string | null) => Effect.Effect<void>
    readonly referencedBundleHashes: Effect.Effect<ReadonlySet<string>>
    readonly setBounds: (bounds: WindowBounds) => Effect.Effect<void>
  }
>()('@blob-1/desktop/app/ServerConfigStore') {
  static readonly layer = Layer.effect(
    ServerConfigStore,
    Effect.gen(function* () {
      const electronApp = yield* ElectronApp
      const safeStorage = yield* ElectronSafeStorage
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const meta = yield* electronApp.metadata
      const configPath = path.join(meta.userDataPath, 'config.json')

      const initialRaw = yield* fs.readFileString(configPath).pipe(Effect.orElseSucceed(() => ''))
      const initial = Option.getOrElse(decodeConfig(initialRaw), () => EMPTY_CONFIG)
      const stateRef = yield* Ref.make<DesktopConfig>(initial)

      const persist = Effect.fn('desktop.config.persist')(function* (next: DesktopConfig) {
        yield* Ref.set(stateRef, next)
        yield* fs.makeDirectory(meta.userDataPath, { recursive: true }).pipe(Effect.ignore)
        const serialized = yield* encodeConfig(next).pipe(Effect.orElseSucceed(() => ''))
        if (serialized) {
          yield* fs.writeFileString(configPath, `${serialized}\n`).pipe(Effect.ignore)
        }
      })

      const get = Ref.get(stateRef)
      const getServerUrl = Effect.map(get, config => config.serverUrl)

      const setServerUrl = Effect.fn('desktop.config.setServerUrl')(function* (url: string | null) {
        const current = yield* Ref.get(stateRef)
        yield* persist({ ...current, serverUrl: url })
      })

      const getToken = Effect.fn('desktop.config.getToken')(function* (origin: string) {
        const current = yield* Ref.get(stateRef)
        const encrypted = current.tokens[origin]
        if (!encrypted) return null
        return yield* safeStorage.decrypt(encrypted)
      })

      const setToken = Effect.fn('desktop.config.setToken')(function* (
        origin: string,
        token: string | null,
      ) {
        const current = yield* Ref.get(stateRef)
        const nextTokens: Record<string, string> = {}
        for (const [key, value] of Object.entries(current.tokens)) {
          if (key !== origin) nextTokens[key] = value
        }
        if (token !== null && token.length > 0) {
          nextTokens[origin] = yield* safeStorage.encrypt(token)
        }
        yield* persist({ ...current, tokens: nextTokens })
      })

      const getBundleHash = Effect.fn('desktop.config.getBundleHash')(function* (origin: string) {
        const current = yield* Ref.get(stateRef)
        return current.bundles?.[origin] ?? null
      })

      const setBundleHash = Effect.fn('desktop.config.setBundleHash')(function* (
        origin: string,
        hash: string | null,
      ) {
        const current = yield* Ref.get(stateRef)
        const nextBundles: Record<string, string> = {}
        for (const [key, value] of Object.entries(current.bundles ?? {})) {
          if (key !== origin) nextBundles[key] = value
        }
        if (hash !== null && hash.length > 0) {
          nextBundles[origin] = hash
        }
        yield* persist({ ...current, bundles: nextBundles })
      })

      const referencedBundleHashes = Effect.map(
        get,
        config => new Set(Object.values(config.bundles ?? {})),
      )

      const setBounds = Effect.fn('desktop.config.setBounds')(function* (bounds: WindowBounds) {
        const current = yield* Ref.get(stateRef)
        yield* persist({ ...current, bounds })
      })

      return ServerConfigStore.of({
        get,
        getServerUrl,
        setServerUrl,
        getToken,
        setToken,
        getBundleHash,
        setBundleHash,
        referencedBundleHashes,
        setBounds,
      })
    }),
  )
}
