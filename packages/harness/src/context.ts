import { Mcp } from '@blob-1/mcp'
import { Extensions } from '@blob-1/extensions'
import { Effect } from 'effect'
import { Settings } from '@blob-1/shared'
import { skills } from '@blob-1/skills'
import { instructions } from '@blob-1/storage'
import { systemPrompt } from './prompts.ts'
import catalog from './tools.json' with { type: 'json' }
import type { Spec } from '@blob-1/llm'

const common = [
  catalog.zoom,
  catalog.date,
  catalog.request_secret,
  catalog.secrets,
  catalog.extension,
  catalog.kv,
]
const chat = [
  catalog.models,
  catalog.spawn,
  catalog.tasks,
  catalog.stop,
  catalog.tell,
  catalog.send,
  catalog.workspace,
  catalog.schedule,
  catalog.unschedule,
  catalog.schedules,
  catalog.watch,
  catalog.unwatch,
  catalog.watches,
  catalog.job,
  catalog.jobs,
  catalog.stop_job,
  catalog.share_stored,
  catalog.pin,
  catalog.checkin,
  catalog.settings,
  catalog.status,
]
const task = [
  catalog.read,
  catalog.write,
  catalog.edit,
  catalog.bash,
  catalog.message,
  catalog.history,
  catalog.search,
  catalog.participants,
  catalog.channels,
  catalog.secret,
  catalog.share_secret,
  catalog.manage_skills,
  catalog.mcp_search,
  catalog.mcp_execute,
  catalog.mcp_resources,
  catalog.mcp_read,
  catalog.mcp_prompts,
  catalog.mcp_prompt,
]
export const context = Effect.fn('context')(function* (kind: 'chat' | 'task', taskId?: string) {
  const specs: Spec[] = [...common, ...(kind === 'chat' ? chat : task)]
  const entries = yield* skills
  const extensions = yield* Extensions
  const shared = {
    workspace: (yield* Settings).workspace,
    extensionPrompts: extensions.prompts(kind),
    taskSkills: entries.filter(item => item.mode === 'both' || item.mode === 'task'),
    servers: (yield* (yield* Mcp).list).servers
      .filter(s => s.status === 'connected')
      .map(s => s.id),
  }
  const chatSkills =
    kind === 'chat' ? entries.filter(item => item.mode === 'both' || item.mode === 'chat') : []
  if (chatSkills.length) specs.push(catalog.skill)
  const system =
    kind === 'chat'
      ? systemPrompt({ ...shared, kind, chatSkills, instructions: (yield* instructions).text })
      : systemPrompt({ ...shared, kind })
  const dynamic = extensions.dynamic(kind, taskId)
  return {
    system,
    specs: [...specs, ...dynamic.map(d => d.spec)],
    dynamic,
  }
})
