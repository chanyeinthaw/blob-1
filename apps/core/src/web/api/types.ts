import type { ServerPushFrame } from '@blob-1/contracts'
import { Context, type Effect } from 'effect'

import type { UpgradedWebSocket } from '../upgrade.ts'

export interface WebApiAccept {
  readonly upgraded: UpgradedWebSocket
  readonly cookieHeader: string | undefined
}

export interface WebApiService {
  readonly accept: (input: WebApiAccept) => Effect.Effect<void>
  readonly publish: PublishPush
}

export class WebApi extends Context.Service<WebApi, WebApiService>()(
  '@blob-1/core/web/api/types/WebApi',
) {}

export type PublishPush = (frame: ServerPushFrame) => Effect.Effect<void>
