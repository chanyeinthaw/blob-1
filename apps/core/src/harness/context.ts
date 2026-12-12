import { Effect } from 'effect'
import type { Runtime } from '../runtime.ts'
import { Settings } from '../shared/services.ts'
import { skills } from '../skills/skills.ts'
import { instructions } from '../storage/settings.ts'
import { CHAT_PROMPT, MESSENGER_PROMPT, SUB_PROMPT } from './prompts.ts'
import { escape } from '../shared/encoding.ts'
import catalog from './tools.json' with { type: 'json' }
import type { Spec } from '../models/language.ts'

const skillInstructions = (kind: 'chat' | 'task', target: string) =>
  kind === 'task'
    ? "Skills hold instructions for specific kinds of work. When your task matches a skill's description, read its file first."
    : target === 'chat'
      ? 'These skills hold instructions for specific kinds of work. When a request matches one, load it with skill before acting.'
      : 'Tasks can load these skills; name the skill in the task when it fits.'
const common = [
  catalog.zoom,
  catalog.date,
  catalog.request_secret,
  catalog.secrets,
  catalog.extension,
]
const chat = [
  catalog.models,
  catalog.spawn,
  catalog.tasks,
  catalog.stop,
  catalog.tell,
  catalog.send,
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
  const sections = ['Working directory: ' + (yield* Settings).workspace]
  for (const target of kind === 'chat' ? ['chat', 'task'] : ['task']) {
    const list = entries.filter(item => item.mode === 'both' || item.mode === target)
    if (!list.length) continue
    if (target === 'chat') specs.push(catalog.skill)
    const tag = kind === 'task' ? 'available_skills' : target + '_skills'
    const items = list.map(
      item =>
        `  <skill>\n    <name>${escape(item.name)}</name>\n    <description>${escape(item.description)}</description>${kind === 'task' ? '\n    <location>' + escape(item.location) + '</location>' : ''}\n  </skill>`,
    )
    const intro = skillInstructions(kind, target)
    sections.push(`${intro}\n\n<${tag}>\n${items.join('\n')}\n</${tag}>`)
  }
  const connected = (yield* rt.servers.list).servers.filter(s => s.status === 'connected')
  if (connected.length) sections.push('MCP servers: ' + connected.map(s => s.id).join(', '))
  const system =
    kind === 'task'
      ? SUB_PROMPT
      : (yield* instructions).text +
        '\n\nThese instructions are current and override anything conflicting in your memory.\n\n' +
        CHAT_PROMPT +
        '\n\n' +
        MESSENGER_PROMPT
  const dynamic = rt.extension.dynamic(kind)
  return {
    system: [system, ...sections].join('\n\n'),
    specs: [...specs, ...dynamic.map(d => d.spec)],
    dynamic,
  }
})
