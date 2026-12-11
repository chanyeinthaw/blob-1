/* oxlint-disable eslint/complexity -- The grouped tool dispatch is intentionally a direct port of the Rust action match. */
import { BunServices } from '@effect/platform-bun'
import { Effect, Path, Schema } from 'effect'

import type { Tool, ToolContext } from '../toolkit/Tool.ts'
import { ToolError } from '../toolkit/Tool.ts'
import { readTool } from '../workspace/read.ts'
import type { SkillsService } from './Skills.ts'
import {
  parseSkillMode,
  type AgentSkill,
  type GitHubSkillPreview,
  type GitHubSource,
  type SkillError,
} from './types.ts'

const SkillInput = Schema.Struct({
  name: Schema.String,
  offset: Schema.optionalKey(Schema.Natural),
})

const SkillFileReadInput = Schema.Struct({
  path: Schema.String,
  offset: Schema.optionalKey(Schema.Natural),
})

const encodeSkillFileRead = Schema.encodeEffect(Schema.fromJsonString(SkillFileReadInput))

const ManageInput = Schema.Struct({
  action: Schema.Literals([
    'list',
    'read',
    'save',
    'adopt',
    'remove',
    'set_mode',
    'github_preview',
    'github_import',
  ]),
  name: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  mode: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  subpath: Schema.optionalKey(Schema.String),
  skills: Schema.optionalKey(Schema.Array(Schema.String)),
})

const decodeArguments = <S extends Schema.Constraint>(name: string, schema: S, args: string) =>
  Schema.decodeEffect(Schema.fromJsonString(schema))(args).pipe(
    Effect.mapError(
      error => new ToolError({ message: `Invalid arguments for tool "${name}": ${error.message}` }),
    ),
  )

const toolError = (error: SkillError) => new ToolError({ message: error.message })

const skillResult = <A>(effect: Effect.Effect<A, SkillError>) =>
  effect.pipe(Effect.mapError(toolError))

const pathService = Path.Path.pipe(Effect.provide(BunServices.layer))

const formatAgentSkills = (skills: ReadonlyArray<AgentSkill>) => {
  if (skills.length === 0) return 'no skills'
  return skills
    .map(
      skill =>
        `${skill.name} (${skill.managed ? 'managed' : 'detected'}, mode ${skill.mode}) — ${skill.description}`,
    )
    .join('\n')
}

const formatGitHubPreview = (source: GitHubSource, skills: ReadonlyArray<GitHubSkillPreview>) => {
  const lines = [
    `${source.repo} commit ${source.commit.slice(0, 8)} path ${source.path === '' ? '/' : source.path}`,
  ]
  lines.push(
    ...skills.map(preview => {
      const conflict =
        preview.conflict === true
          ? ' (replaces managed)'
          : preview.conflict === false
            ? ' (replaces detected)'
            : ''
      return `${preview.skill.name} — ${preview.skill.description} [${preview.skill.folder} folder, ${preview.skill.files} files${conflict}]`
    }),
  )
  return lines.join('\n')
}

const makeSkillTool = (skills: SkillsService) => {
  const run = Effect.fn('Skills.skill.run')(function* (args: string, context: ToolContext) {
    const input = yield* decodeArguments('skill', SkillInput, args)
    const entries = yield* skillResult(skills.usableEntries('chat'))
    const entry = entries.find(skill => skill.name === input.name)
    if (entry === undefined) {
      return yield* new ToolError({ message: `no skill named ${input.name}` })
    }
    const readInput =
      input.offset === undefined
        ? { path: entry.location }
        : { path: entry.location, offset: input.offset }
    const readArguments = yield* encodeSkillFileRead(readInput).pipe(
      Effect.mapError(
        error =>
          new ToolError({ message: `Could not encode skill read arguments: ${error.message}` }),
      ),
    )
    const read = yield* readTool.run(readArguments, context)
    const paths = yield* pathService
    return {
      content: `${read.content}\n\nFiles this skill refers to are in ${paths.dirname(entry.location)}; tasks can read them.`,
    }
  })

  return {
    spec: {
      name: 'skill',
      description:
        "Load a skill's instructions by name from chat_skills. A long skill comes in parts; pass the offset it names to continue.",
      inputSchema:
        '{"type":"object","properties":{"name":{"type":"string"},"offset":{"type":"integer"}},"required":["name"]}',
    },
    scopes: ['chat'],
    run,
  } satisfies Tool
}

export const chatSkillTools = (skills: SkillsService) =>
  skills.usableEntries('chat').pipe(
    Effect.map(entries => (entries.length === 0 ? [] : [makeSkillTool(skills)])),
    Effect.mapError(toolError),
  )

const clean = (value: string | undefined) => {
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === '' ? undefined : trimmed
}

const required = (value: string | undefined, field: string) => {
  const cleaned = clean(value)
  if (cleaned === undefined) return Effect.fail(new ToolError({ message: `${field} is required` }))
  return Effect.succeed(cleaned)
}

const mutating = (action: string) =>
  action === 'save' ||
  action === 'adopt' ||
  action === 'remove' ||
  action === 'set_mode' ||
  action === 'github_import'

export const manageSkillsTool = (skills: SkillsService) => {
  const run = Effect.fn('Skills.manageSkills.run')(function* (args: string, context: ToolContext) {
    const input = yield* decodeArguments('manage_skills', ManageInput, args)
    if (mutating(input.action) && context.origin !== 'web') {
      return yield* new ToolError({
        message: 'mutating skills is allowed only from web chat; ask for this change there',
      })
    }

    const content = yield* Effect.gen(function* () {
      if (input.action === 'list') {
        return formatAgentSkills(yield* skillResult(skills.list))
      }
      if (input.action === 'read') {
        const name = yield* required(input.name, 'name')
        const detail = yield* skillResult(skills.read(name))
        let out = `${detail.skill.name} (${detail.skill.managed ? 'managed' : 'detected'}, mode ${detail.skill.mode})\n\n${detail.body}`
        if (detail.files.length > 0) out += `\n\nother files:\n${detail.files.join('\n')}`
        return out
      }
      if (input.action === 'save') {
        const path = yield* required(input.path, 'path')
        const name = yield* skillResult(skills.save(context.workspace, path))
        return `saved skill ${name} from ${path}`
      }
      if (input.action === 'adopt') {
        const name = yield* required(input.name, 'name')
        yield* skillResult(skills.adopt(name))
        return `adopted ${name}; it is now managed`
      }
      if (input.action === 'remove') {
        const name = yield* required(input.name, 'name')
        yield* skillResult(skills.remove(name))
        return `removed ${name}`
      }
      if (input.action === 'set_mode') {
        const name = yield* required(input.name, 'name')
        const rawMode = yield* required(input.mode, 'mode')
        const mode = parseSkillMode(rawMode)
        if (mode === undefined) {
          return yield* new ToolError({ message: 'mode must be one of both, chat, task or off' })
        }
        yield* skillResult(skills.setMode(name, mode))
        return `${name}: mode ${mode}`
      }
      if (input.action === 'github_preview') {
        const url = yield* required(input.url, 'url')
        const [source, previews] = yield* skillResult(
          skills.previewGitHub(url, clean(input.subpath) ?? ''),
        )
        return formatGitHubPreview(source, previews)
      }
      const url = yield* required(input.url, 'url')
      const names = input.skills?.map(skill => skill.trim()).filter(skill => skill !== '')
      const imported = yield* skillResult(
        skills.importGitHub(url, clean(input.subpath) ?? '', names),
      )
      return `imported\n${formatAgentSkills(imported)}`
    })

    return { content }
  })

  return {
    spec: {
      name: 'manage_skills',
      description:
        "Manage this bot's skills: list or read them, save a workspace folder containing SKILL.md as a managed skill, adopt a detected skill, remove one, set where it may be used, or preview/import skills from GitHub. Mutations (save, adopt, remove, set_mode, github_import) should only be performed when requested from a DM, web chat, or the bot's home channel.",
      inputSchema:
        '{"type":"object","properties":{"action":{"type":"string","enum":["list","read","save","adopt","remove","set_mode","github_preview","github_import"],"description":"What to do"},"name":{"type":"string","description":"Skill name (for read, adopt, remove and set_mode)"},"path":{"type":"string","description":"Workspace folder path containing SKILL.md (for save)"},"mode":{"type":"string","enum":["both","chat","task","off"],"description":"Where the skill may be used (for set_mode)"},"url":{"type":"string","description":"GitHub repo, tree or blob URL (for github_preview and github_import)"},"subpath":{"type":"string","description":"Optional subdirectory for a GitHub import"},"skills":{"type":"array","items":{"type":"string"},"description":"Skill names to import with github_import; omit to import all found"}},"required":["action"]}',
    },
    scopes: ['task'],
    run,
  } satisfies Tool
}
