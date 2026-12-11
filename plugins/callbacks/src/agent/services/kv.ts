import { Context, Effect, Layer, Schema } from 'effect'

import { PluginClient } from '../internal.ts'
import { toIpcError, type IpcError } from '../ipc.ts'
import type { KvBatchOperation, KvEntry } from '../protocol/index.ts'

export interface KvService {
  readonly get: (key: string) => Effect.Effect<KvEntry | null, IpcError>
  readonly set: (
    key: string,
    value: Schema.Json,
    ifVersion?: number,
  ) => Effect.Effect<KvEntry, IpcError>
  readonly list: (prefix: string) => Effect.Effect<ReadonlyArray<KvEntry>, IpcError>
  readonly delete: (key: string) => Effect.Effect<void, IpcError>
  readonly batch: (ops: ReadonlyArray<KvBatchOperation>) => Effect.Effect<void, IpcError>
}

export class Kv extends Context.Service<Kv, KvService>()(
  '@blob-1/plugin-callbacks/agent/services/kv',
) {
  static readonly get = Effect.fn('Kv.get')((key: string) =>
    Effect.flatMap(Kv, service => service.get(key)),
  )
  static readonly set = Effect.fn('Kv.set')((key: string, value: Schema.Json, ifVersion?: number) =>
    Effect.flatMap(Kv, service => service.set(key, value, ifVersion)),
  )
  static readonly list = Effect.fn('Kv.list')((prefix: string) =>
    Effect.flatMap(Kv, service => service.list(prefix)),
  )
  static readonly delete = Effect.fn('Kv.delete')((key: string) =>
    Effect.flatMap(Kv, service => service.delete(key)),
  )
  static readonly batch = Effect.fn('Kv.batch')((ops: ReadonlyArray<KvBatchOperation>) =>
    Effect.flatMap(Kv, service => service.batch(ops)),
  )

  static readonly layer = Layer.effect(
    Kv,
    Effect.gen(function* () {
      const { client } = yield* PluginClient
      return Kv.of({
        get: Effect.fn('Kv.get')((key: string) =>
          client['kv.get']({ key }).pipe(Effect.mapError(toIpcError)),
        ),
        set: Effect.fn('Kv.set')((key: string, value: Schema.Json, ifVersion?: number) =>
          client['kv.set'](
            ifVersion === undefined ? { key, value } : { key, value, ifVersion },
          ).pipe(Effect.mapError(toIpcError)),
        ),
        list: Effect.fn('Kv.list')((prefix: string) =>
          client['kv.list']({ prefix }).pipe(Effect.mapError(toIpcError)),
        ),
        delete: Effect.fn('Kv.delete')((key: string) =>
          client['kv.delete']({ key }).pipe(Effect.mapError(toIpcError), Effect.asVoid),
        ),
        batch: Effect.fn('Kv.batch')((ops: ReadonlyArray<KvBatchOperation>) =>
          client['kv.batch']({ ops: [...ops] }).pipe(Effect.mapError(toIpcError), Effect.asVoid),
        ),
      })
    }),
  )
}
