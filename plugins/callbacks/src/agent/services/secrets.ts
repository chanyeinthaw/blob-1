import { Context, Effect, Layer } from 'effect'

import { PluginClient } from '../internal.ts'
import { toIpcError, type IpcError } from '../ipc.ts'

export interface SecretsService {
  readonly get: (name: string) => Effect.Effect<string | null, IpcError>
  readonly set: (name: string, value: string) => Effect.Effect<void, IpcError>
  readonly delete: (name: string) => Effect.Effect<void, IpcError>
  readonly list: Effect.Effect<ReadonlyArray<string>, IpcError>
}

export class Secrets extends Context.Service<Secrets, SecretsService>()(
  '@blob-1/plugin-callbacks/agent/services/secrets',
) {
  static readonly get = Effect.fn('Secrets.get')((name: string) =>
    Effect.flatMap(Secrets, service => service.get(name)),
  )
  static readonly set = Effect.fn('Secrets.set')((name: string, value: string) =>
    Effect.flatMap(Secrets, service => service.set(name, value)),
  )
  static readonly delete = Effect.fn('Secrets.delete')((name: string) =>
    Effect.flatMap(Secrets, service => service.delete(name)),
  )
  static readonly list = Effect.flatMap(Secrets, service => service.list)

  static readonly layer = Layer.effect(
    Secrets,
    Effect.gen(function* () {
      const { client } = yield* PluginClient
      return Secrets.of({
        get: Effect.fn('Secrets.get')((name: string) =>
          client['secrets.get']({ name }).pipe(Effect.mapError(toIpcError)),
        ),
        set: Effect.fn('Secrets.set')((name: string, value: string) =>
          client['secrets.set']({ name, value }).pipe(Effect.mapError(toIpcError), Effect.asVoid),
        ),
        delete: Effect.fn('Secrets.delete')((name: string) =>
          client['secrets.delete']({ name }).pipe(Effect.mapError(toIpcError), Effect.asVoid),
        ),
        list: client['secrets.list'](undefined).pipe(Effect.mapError(toIpcError)),
      })
    }),
  )
}
