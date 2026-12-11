import { YAML } from 'bun'
import { Option, Schema } from 'effect'

export const SKILL_FILE = 'SKILL.md'

export const validSkillName = (name: string) =>
  name !== '' && !name.startsWith('.') && !name.includes('/')

const FrontmatterYaml = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
})

const decodeFrontmatterYaml = Schema.decodeUnknownOption(FrontmatterYaml)

const yamlFrontmatter = (header: string) => {
  try {
    const decoded = decodeFrontmatterYaml(YAML.parse(header))
    return Option.isSome(decoded) ? decoded.value : undefined
  } catch {
    return undefined
  }
}

const lineFrontmatter = (header: string) => {
  let name: string | undefined
  let description: string | undefined
  for (const line of header.split(/\r?\n/)) {
    const colon = line.indexOf(':')
    if (colon === -1) continue
    const key = line.slice(0, colon).trim()
    const value = line
      .slice(colon + 1)
      .trim()
      .replace(/^["']+|["']+$/g, '')
    if (key === 'name') name = value
    else if (key === 'description') description = value
  }
  if (name === undefined || description === undefined) return undefined
  return { name, description }
}

export const parseFrontmatter = (content: string) => {
  if (!content.startsWith('---')) return undefined
  const body = content.slice(3).replace(/^[\r\n]+/, '')
  const end = body.indexOf('\n---')
  if (end === -1) return undefined
  const header = body.slice(0, end)
  const parsed = yamlFrontmatter(header) ?? lineFrontmatter(header)
  if (parsed === undefined) return undefined
  const name = parsed.name.trim()
  const description = parsed.description.trim()
  if (name === '' || description === '') return undefined
  return { name, description }
}

export interface SkillFile {
  readonly path: string
  readonly mode: number
  readonly content: Uint8Array
}

export interface SkillInfo {
  readonly name: string
  readonly description: string
  readonly hash: string
}

export interface SkillBundle {
  readonly name: string
  readonly hash: string
  readonly files: ReadonlyArray<SkillFile>
}

export interface SkillEntry {
  readonly name: string
  readonly description: string
  readonly location: string
  readonly managed: boolean
}

export const SkillMode = Schema.Literals(['both', 'chat', 'task', 'off'])
export type SkillMode = typeof SkillMode.Type

export const parseSkillMode = (value: string) =>
  value === 'both' || value === 'chat' || value === 'task' || value === 'off' ? value : undefined

export const allowsChat = (mode: SkillMode) => mode === 'both' || mode === 'chat'

export const allowsTask = (mode: SkillMode) => mode === 'both' || mode === 'task'

export interface AgentSkill {
  readonly name: string
  readonly description: string
  readonly folder: string
  readonly managed: boolean
  readonly mode: SkillMode
}

export interface GitHubSource {
  readonly repo: string
  readonly commit: string
  readonly path: string
}

export interface GitHubFoundSkill {
  readonly folder: string
  readonly name: string
  readonly description: string
  readonly files: number
  readonly bytes: number
}

export interface GitHubSkillPreview {
  readonly skill: GitHubFoundSkill
  readonly conflict: boolean | undefined
}

export interface SkillDetail {
  readonly skill: AgentSkill
  readonly body: string
  readonly files: ReadonlyArray<string>
}

export class SkillError extends Schema.TaggedError<SkillError, { readonly brand: unique symbol }>()(
  'SkillError',
  {
    operation: Schema.String,
    message: Schema.String,
  },
) {}

const isSkillError = Schema.is(SkillError)

export const skillError = (operation: string) => (cause: unknown) =>
  isSkillError(cause)
    ? cause
    : new SkillError({
        operation,
        message: cause instanceof Error ? cause.message : String(cause),
      })

export const invalidSkill = (operation: string, message: string) =>
  new SkillError({ operation, message })
