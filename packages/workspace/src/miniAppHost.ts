import { Context, type Effect } from 'effect'
import type { MiniAppPage } from '@blob-1/contracts'
import type { Problem } from '@blob-1/shared'
export interface MiniAppBundle {
  readonly dir: string
  readonly ui: typeof MiniAppPage.Type | undefined
}
export class MiniAppHost extends Context.Service<
  MiniAppHost,
  {
    readonly load: (id: string) => Effect.Effect<MiniAppBundle & { name: string }, Problem>
  }
>()('@blob-1/workspace/miniAppHost') {}
