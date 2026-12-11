import type { ManagedRuntime } from 'effect'

import type { AgentEnv } from './api.ts'
import type { PluginClient } from './internal.ts'
import type { HttpRegistry } from './services/http.ts'
import type { MessengerRegistry } from './services/messenger.ts'
import type { ToolRegistry } from './services/tools.ts'

export type AgentRuntimeEnv =
  | AgentEnv
  | PluginClient
  | HttpRegistry
  | MessengerRegistry
  | ToolRegistry

export type AgentRuntime = ManagedRuntime.ManagedRuntime<AgentRuntimeEnv, never>
