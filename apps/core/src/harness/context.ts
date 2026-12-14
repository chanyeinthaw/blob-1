import { Effect } from 'effect'
import type { Runtime } from '../runtime.ts'
import { Settings } from '../shared/services.ts'
import { skills } from '../skills/skills.ts'
import { instructions } from '../storage/settings.ts'
import { systemPrompt } from './prompts.ts'
import catalog from './tools.json' with { type: 'json' }
import type { Spec } from '../models/language.ts'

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
export const context = Effect.fn('context')(function* (rt: Runtime, kind: 'chat' | 'task') {
  const specs: Spec[] = [...common, ...(kind === 'chat' ? chat : task)]
  const entries = yield* skills
  const shared = {
    workspace: (yield* Settings).workspace,
    taskSkills: entries.filter(item => item.mode === 'both' || item.mode === 'task'),
    servers: (yield* rt.servers.list).servers.filter(s => s.status === 'connected').map(s => s.id),
  }
  const chatSkills =
    kind === 'chat' ? entries.filter(item => item.mode === 'both' || item.mode === 'chat') : []
  if (chatSkills.length) specs.push(catalog.skill)
  const system =
    kind === 'chat'
      ? systemPrompt({ ...shared, kind, chatSkills, instructions: (yield* instructions).text })
      : systemPrompt({ ...shared, kind })
  const dynamic = rt.extension.dynamic(kind)
  return {
    system,
    specs: [...specs, ...dynamic.map(d => d.spec)],
    dynamic,
  }
})
