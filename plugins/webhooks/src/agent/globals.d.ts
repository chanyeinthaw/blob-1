import type { Effect } from 'effect'

import type { AgentApi, AgentEnv, UiContext, UiMount } from './api.ts'
declare global {
  var Agent: AgentApi

  namespace Agent {
    namespace UI {
      /** Context passed to a plugin UI mount. `fetch` resolves paths against the plugin's route base and uses same-origin credentials. */
      type Context = UiContext
      /** Mount a plugin UI into the supplied shadow root and return its cleanup, synchronously or asynchronously. */
      type Mount = UiMount
    }
  }

  /** Effect exported as `main` from `src/plugin.ts`; returning marks registration complete. */
  type BlobPluginMain = Effect.Effect<void, Error, AgentEnv>
}

export type { AgentApi, AgentEnv }
