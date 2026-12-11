import type { ChatMessage } from '@blob-1/contracts'
import { Duration, Effect, Schedule } from 'effect'
import { SqlClient } from 'effect/sql'

import type { WebChatService } from '../../messengers/index.ts'
import type { AgentRegistry } from '../../serve/agents.ts'
import { agentBusy } from './activity.ts'
import { sqlite } from './data.ts'
import type { PublishPush } from './types.ts'

interface MonitorDeps {
  readonly sql: SqlClient.SqlClient
  readonly webChat: WebChatService
  readonly registry: AgentRegistry
}

interface AgentRow {
  readonly id: string
}

interface MessageRow {
  readonly id: number
  readonly bot: number
  readonly text: string
  readonly created_at: number
}

interface Watch {
  lastMessageId: number
  busy: boolean
  typingUntil: number | null
  initialized: boolean
}

interface PushMonitor {
  readonly scan: Effect.Effect<void, string>
  readonly run: Effect.Effect<void>
}

const SCAN_INTERVAL = Duration.millis(200)
const MESSAGE_BATCH = 100

const toMessage = (row: MessageRow) =>
  ({
    id: row.id,
    bot: row.bot === 1,
    text: row.text,
    createdAt: row.created_at,
  }) satisfies ChatMessage

export const pushMonitor = (deps: MonitorDeps, publish: PublishPush) => {
  const watches = new Map<string, Watch>()

  const scan = Effect.gen(function* () {
    const agents = yield* sqlite(deps.sql<AgentRow>`SELECT id FROM agents ORDER BY id`)
    const live = new Set(agents.map(agent => agent.id))
    for (const agentId of watches.keys()) {
      if (!live.has(agentId)) watches.delete(agentId)
    }

    for (const agent of agents) {
      const watch = watches.get(agent.id) ?? {
        lastMessageId: 0,
        busy: false,
        typingUntil: null,
        initialized: false,
      }
      const rows = yield* sqlite(deps.sql<MessageRow>`
        SELECT id, bot, text, created_at FROM web_messages
        WHERE agent_id = ${agent.id} AND id > ${watch.lastMessageId}
        ORDER BY id LIMIT ${MESSAGE_BATCH}
      `)
      const status = yield* deps.webChat.status(agent.id)
      const busy = yield* agentBusy(deps.registry, deps.webChat, agent.id)
      const typingUntil = status.typingUntil ?? null

      if (watch.initialized) {
        for (const row of rows) {
          yield* publish({ type: 'webMessage', agentId: agent.id, message: toMessage(row) })
        }
        if (typingUntil !== watch.typingUntil) {
          yield* publish({ type: 'typing', agentId: agent.id, typingUntil })
        }
        if (busy !== watch.busy) {
          yield* publish({ type: 'activity', agentId: agent.id, state: busy ? 'busy' : 'idle' })
        }
      }

      const last = rows.at(-1)
      if (last !== undefined) watch.lastMessageId = last.id
      watch.busy = busy
      watch.typingUntil = typingUntil
      watch.initialized = true
      watches.set(agent.id, watch)
    }
  })

  const loggedScan = scan.pipe(
    Effect.catch(error => Effect.logWarning(`web push scan failed: ${error}`)),
  )

  const run = loggedScan.pipe(Effect.repeat(Schedule.spaced(SCAN_INTERVAL)), Effect.asVoid)

  return { scan, run } satisfies PushMonitor
}
