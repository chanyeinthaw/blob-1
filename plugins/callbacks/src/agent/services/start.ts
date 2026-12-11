import { Context, Effect } from 'effect'

export interface StartService {
  readonly agent: string
  readonly publicUrl: string | null
  readonly routeBase: string
  readonly dataDir: string
  readonly workspace: string
}

export class Start extends Context.Service<Start, StartService>()(
  '@blob-1/plugin-callbacks/agent/services/start',
) {
  static readonly agent = Effect.map(Start, service => service.agent)
  static readonly publicUrl = Effect.map(Start, service => service.publicUrl)
  static readonly routeBase = Effect.map(Start, service => service.routeBase)
  static readonly dataDir = Effect.map(Start, service => service.dataDir)
  static readonly workspace = Effect.map(Start, service => service.workspace)
}
