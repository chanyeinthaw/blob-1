import { Layer } from 'effect'

import type { StartConfig } from './protocol/index.ts'
import { Backup } from './services/backup.ts'
import { Chat } from './services/chat.ts'
import { Decision } from './services/decision.ts'
import { httpLayer, httpRegistryLayer } from './services/http.ts'
import { Kv } from './services/kv.ts'
import { Llm } from './services/llm.ts'
import { Log } from './services/log.ts'
import { MessengerRegistry } from './services/messenger.ts'
import { Secrets } from './services/secrets.ts'
import { Start } from './services/start.ts'
import { ToolRegistry } from './services/tools.ts'

const registryLayer = Layer.mergeAll(ToolRegistry.layer, httpRegistryLayer, MessengerRegistry.layer)

const serviceLayer = Layer.mergeAll(
  ToolRegistry.layerWithTools,
  httpLayer,
  MessengerRegistry.layerWithMessenger,
  Backup.layer,
  Chat.layer,
  Decision.layer,
  Kv.layer,
  Llm.layer,
  Log.layer,
  Secrets.layer,
).pipe(Layer.provideMerge(registryLayer))

export const agentLayer = (start: StartConfig) =>
  Layer.mergeAll(Layer.succeed(Start, start), serviceLayer)
