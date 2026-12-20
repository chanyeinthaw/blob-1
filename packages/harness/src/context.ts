import { Mcp } from '@blob-1/mcp'
import { Extensions } from '@blob-1/extensions'
import { Effect } from 'effect'
import type { AnyTool } from '@blob-1/llm'
import { Settings } from '@blob-1/shared'
import { skills } from '@blob-1/skills'
import { instructions } from '@blob-1/storage'
import { systemPrompt } from './prompts.ts'
import { chatTools, skillTool, taskTools } from './catalog.ts'

export const context = Effect.fn('context')(function* (kind: 'chat' | 'task', taskId?: string) {
  const tools: AnyTool[] = [...(kind === 'chat' ? chatTools : taskTools)]
  const entries = yield* skills
  const extensions = yield* Extensions
  const shared = {
    workspace: (yield* Settings).workspace,
    extensionPrompts: extensions.prompts(kind),
    toolExtensions: extensions.toolExtensions(kind),
    taskSkills: entries.filter(item => item.mode === 'both' || item.mode === 'task'),
    servers: (yield* (yield* Mcp).list).servers
      .filter(s => s.status === 'connected')
      .map(s => s.id),
  }
  const chatSkills =
    kind === 'chat' ? entries.filter(item => item.mode === 'both' || item.mode === 'chat') : []
  if (chatSkills.length) tools.push(skillTool)
  const system =
    kind === 'chat'
      ? systemPrompt({ ...shared, kind, chatSkills, instructions: (yield* instructions).text })
      : systemPrompt({ ...shared, kind })
  return {
    kind,
    taskId,
    system,
    tools,
  }
})
