import { Context, Effect, Layer } from 'effect'
import * as Electron from 'electron'

const ENCRYPTED_PREFIX = 'enc:'
const PLAIN_PREFIX = 'plain:'

export class ElectronSafeStorage extends Context.Service<
  ElectronSafeStorage,
  {
    readonly encrypt: (plain: string) => Effect.Effect<string>
    readonly decrypt: (encoded: string) => Effect.Effect<string | null>
  }
>()('@blob-1/desktop/electron/ElectronSafeStorage') {
  static readonly layer = Layer.succeed(
    ElectronSafeStorage,
    ElectronSafeStorage.of({
      encrypt: plain =>
        Effect.sync(() => {
          if (Electron.safeStorage.isEncryptionAvailable()) {
            return ENCRYPTED_PREFIX + Electron.safeStorage.encryptString(plain).toString('base64')
          }
          return PLAIN_PREFIX + Buffer.from(plain, 'utf8').toString('base64')
        }),
      decrypt: encoded =>
        Effect.sync(() => {
          try {
            if (encoded.startsWith(ENCRYPTED_PREFIX)) {
              if (!Electron.safeStorage.isEncryptionAvailable()) return null
              const buffer = Buffer.from(encoded.slice(ENCRYPTED_PREFIX.length), 'base64')
              return Electron.safeStorage.decryptString(buffer)
            }
            if (encoded.startsWith(PLAIN_PREFIX)) {
              return Buffer.from(encoded.slice(PLAIN_PREFIX.length), 'base64').toString('utf8')
            }
            return null
          } catch {
            return null
          }
        }),
    }),
  )
}
