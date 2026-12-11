import type { SkillEntry } from './types.ts'

export type PromptMcpServer = readonly [id: string, description: string]

const escape = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

const skillList = (skills: ReadonlyArray<SkillEntry>) =>
  skills
    .map(
      skill =>
        `  <skill>\n    <name>${escape(skill.name)}</name>\n    <description>${escape(skill.description)}</description>\n  </skill>`,
    )
    .join('\n')

const renderChatSkillsSection = (skills: ReadonlyArray<SkillEntry>) =>
  `These skills hold instructions for specific kinds of work. When a request matches one, load it with skill before acting.\n\n<chat_skills>\n${skillList(skills)}\n</chat_skills>`

const renderTaskSkillsSection = (skills: ReadonlyArray<SkillEntry>) =>
  `Tasks can load these skills; name the skill in the task when it fits.\n\n<task_skills>\n${skillList(skills)}\n</task_skills>`

const mcpSectionForChat = (mcp: ReadonlyArray<PromptMcpServer>) => {
  if (mcp.length === 0) return undefined
  const servers = mcp.map(([id, description]) => `- ${id}: ${description}`).join('\n')
  return `Tasks can use these connected MCP servers; name the relevant server in the task when it fits:\n\n${servers}`
}

export const buildChatPrompt = (
  workspace: string,
  chatSkills: ReadonlyArray<SkillEntry>,
  taskSkills: ReadonlyArray<SkillEntry>,
  mcp: ReadonlyArray<PromptMcpServer>,
) => {
  const sections = [`Working directory: ${workspace}`]
  if (chatSkills.length > 0) sections.push(renderChatSkillsSection(chatSkills))
  if (taskSkills.length > 0) sections.push(renderTaskSkillsSection(taskSkills))
  const servers = mcpSectionForChat(mcp)
  if (servers !== undefined) sections.push(servers)
  return sections.join('\n\n')
}
