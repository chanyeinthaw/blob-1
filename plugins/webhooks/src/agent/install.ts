import type { AgentApi } from './api.ts'
import { Backup } from './services/backup.ts'
import { Chat } from './services/chat.ts'
import { Decision } from './services/decision.ts'
import { Http } from './services/http.ts'
import { Kv } from './services/kv.ts'
import { Llm } from './services/llm.ts'
import { Log } from './services/log.ts'
import { Messenger } from './services/messenger.ts'
import { Secrets } from './services/secrets.ts'
import { Start } from './services/start.ts'
import { Tools } from './services/tools.ts'

export const agentApi: AgentApi = {
  Backup,
  Chat,
  Decision,
  Http,
  Kv,
  Llm,
  Log,
  Messenger,
  Secrets,
  Start,
  Tools,
}

globalThis.Agent = agentApi
