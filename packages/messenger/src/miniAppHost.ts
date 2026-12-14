import { Context, type Effect } from 'effect'
import type { MiniAppSurface } from '@blob-1/contracts'
import type { Problem } from '@blob-1/shared'
export class MiniAppHost extends Context.Service<
  MiniAppHost,
  {
    readonly resolve: (ui: MiniAppSurface) => Effect.Effect<MiniAppSurface, Problem>
  }
>()('@blob-1/messenger/miniAppHost') {}
