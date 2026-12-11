import { Context, Effect, Layer } from 'effect'

import { PluginClient } from '../internal.ts'
import { toIpcError, type IpcError } from '../ipc.ts'
import type { BackupCreateReply } from '../protocol/index.ts'

export interface BackupService {
  readonly create: Effect.Effect<BackupCreateReply, IpcError>
}

export class Backup extends Context.Service<Backup, BackupService>()(
  '@blob-1/plugin-callbacks/agent/services/backup',
) {
  static readonly create = Effect.flatMap(Backup, service => service.create)

  static readonly layer = Layer.effect(
    Backup,
    Effect.gen(function* () {
      const { client } = yield* PluginClient
      return Backup.of({
        create: client['backup.create'](undefined).pipe(Effect.mapError(toIpcError)),
      })
    }),
  )
}
