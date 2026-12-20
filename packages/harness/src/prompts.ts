import { escape } from '@blob-1/shared/encoding'
import chat from './prompts/chat.txt' with { type: 'text' }
import task from './prompts/task.txt' with { type: 'text' }

interface Skill {
  readonly name: string
  readonly description: string
  readonly location: string
}

interface ExtensionPrompt {
  readonly extension: string
  readonly text: string
}

interface PromptContext {
  readonly workspace: string
  readonly extensionPrompts: readonly ExtensionPrompt[]
  readonly toolExtensions: readonly string[]
  readonly servers: readonly string[]
  readonly taskSkills: readonly Skill[]
}

type PromptInput = PromptContext &
  (
    | {
        readonly kind: 'chat'
        readonly instructions: string
        readonly chatSkills: readonly Skill[]
      }
    | { readonly kind: 'task' }
  )

const skillList = (skills: readonly Skill[], withLocation: boolean) =>
  skills
    .map(skill =>
      [
        '  <skill>',
        '    <name>' + escape(skill.name) + '</name>',
        '    <description>' + escape(skill.description) + '</description>',
        ...(withLocation ? ['    <location>' + escape(skill.location) + '</location>'] : []),
        '  </skill>',
      ].join('\n'),
    )
    .join('\n')

export function systemPrompt(input: PromptInput) {
  const fields = new Map(
    Object.entries({
      instructions: input.kind === 'chat' ? input.instructions : '',
      workspace: input.workspace,
      chatSkills: input.kind === 'chat' ? skillList(input.chatSkills, false) : '',
      taskSkills: skillList(input.taskSkills, input.kind === 'task'),
      extensions: input.toolExtensions.join(', '),
      servers: input.servers.join(', '),
    }),
  )
  const template = input.kind === 'chat' ? chat : task
  const extensions = input.extensionPrompts.map(
    p =>
      '<extension_instructions extension="' +
      escape(p.extension) +
      '">\n' +
      p.text +
      '\n</extension_instructions>',
  )
  const base = template
    .trimEnd()
    .split('\n\n')
    .flatMap(paragraph => {
      let omit = false
      const rendered = paragraph.replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
        const value = fields.get(name)
        if (value === undefined) throw new Error('Unknown prompt field ' + name)
        if (!value) omit = true
        return value
      })
      return omit ? [] : [rendered]
    })
  return [...base, ...extensions].join('\n\n')
}
