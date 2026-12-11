import type { Backup } from './services/backup.ts'
import type { Chat } from './services/chat.ts'
import type { Decision } from './services/decision.ts'
import type { Http } from './services/http.ts'
import type { Kv } from './services/kv.ts'
import type { Llm } from './services/llm.ts'
import type { Log } from './services/log.ts'
import type { Messenger } from './services/messenger.ts'
import type { Secrets } from './services/secrets.ts'
import type { Start } from './services/start.ts'
import type { Tools } from './services/tools.ts'

export interface UiContext {
  readonly agentId: string
  readonly plugin: string
  readonly fetch: (path: string, init?: RequestInit) => Promise<Response>
  readonly theme: 'light' | 'dark'
}

export type UiMount = (
  root: HTMLElement | ShadowRoot,
  ctx: UiContext,
) => (() => void) | Promise<() => void>

export type AgentEnv =
  | Backup
  | Chat
  | Decision
  | Http
  | Kv
  | Llm
  | Log
  | Messenger
  | Secrets
  | Start
  | Tools

export interface AgentApi {
  readonly Backup: typeof Backup
  readonly Chat: typeof Chat
  readonly Decision: typeof Decision
  readonly Http: typeof Http
  readonly Kv: typeof Kv
  readonly Llm: typeof Llm
  readonly Log: typeof Log
  readonly Messenger: typeof Messenger
  readonly Secrets: typeof Secrets
  readonly Start: typeof Start
  readonly Tools: typeof Tools
}
