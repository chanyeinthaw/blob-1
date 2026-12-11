import type { AgentSkillsState, GithubSkillsPreview, RequestPayload } from '@blob-1/contracts'
import { Context, Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'

import { Skills, type SkillsService } from '../../skills/index.ts'
import { requireAgent } from './data.ts'
import type { HandlerDeps } from './typesInternal.ts'

const skillError = (error: { readonly message: string }) => error.message

const wireList = (skills: SkillsService) =>
  skills.list.pipe(
    Effect.map(entries => ({
      skills: entries.map(skill => ({
        name: skill.name,
        description: skill.description,
        source: skill.managed ? ('managed' as const) : ('detected' as const),
        mode: skill.mode,
      })),
    })),
    Effect.mapError(skillError),
  )

const ephemeralSkills = Effect.fn('WebApi.ephemeralSkills')(function* (
  deps: HandlerDeps,
  agentId: string,
) {
  const context = yield* Layer.build(
    Skills.layer({ agentId, dataDir: deps.dataDir, detectedDir: deps.skillsDir }),
  ).pipe(Effect.provideService(SqlClient.SqlClient, deps.sql))
  return Context.get(context, Skills)
})

const withSkills = <A>(
  deps: HandlerDeps,
  agentId: string,
  use: (skills: SkillsService) => Effect.Effect<A, string>,
) => {
  const entry = deps.registry.entries.get(agentId)
  if (entry !== undefined) return use(Context.get(entry.context, Skills))
  return Effect.scoped(Effect.flatMap(ephemeralSkills(deps, agentId), skills => use(skills)))
}

export const listSkills = (deps: HandlerDeps) =>
  Effect.fn('WebApi.listSkills')(function* (payload: RequestPayload<'agents.skills.list'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    return yield* withSkills(deps, payload.agentId, skills => wireList(skills))
  })

export const setSkillMode = (deps: HandlerDeps) =>
  Effect.fn('WebApi.setSkillMode')(function* (payload: RequestPayload<'agents.skills.setMode'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    return yield* withSkills(deps, payload.agentId, skills =>
      skills.setMode(payload.name, payload.mode).pipe(
        Effect.flatMap(() => wireList(skills)),
        Effect.mapError(skillError),
      ),
    )
  })

export const removeSkill = (deps: HandlerDeps) =>
  Effect.fn('WebApi.removeSkill')(function* (payload: RequestPayload<'agents.skills.remove'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    return yield* withSkills(deps, payload.agentId, skills =>
      skills.remove(payload.name).pipe(
        Effect.flatMap(() => wireList(skills)),
        Effect.mapError(skillError),
      ),
    )
  })

export const previewGithubSkills = (deps: HandlerDeps) =>
  Effect.fn('WebApi.previewGithubSkills')(function* (
    payload: RequestPayload<'agents.skills.githubPreview'>,
  ) {
    yield* requireAgent(deps.sql, payload.agentId)
    return yield* withSkills(deps, payload.agentId, skills =>
      skills.previewGitHub(payload.url, payload.path).pipe(
        Effect.map(([source, previews]) => ({
          repo: source.repo,
          commit: source.commit,
          path: source.path,
          skills: previews.map(preview => ({
            folder: preview.skill.folder,
            name: preview.skill.name,
            description: preview.skill.description,
            files: preview.skill.files,
            bytes: preview.skill.bytes,
            conflict:
              preview.conflict === undefined ? null : preview.conflict ? 'managed' : 'detected',
          })),
        })),
        Effect.mapError(skillError),
      ),
    )
  })

export const importGithubSkills = (deps: HandlerDeps) =>
  Effect.fn('WebApi.importGithubSkills')(function* (
    payload: RequestPayload<'agents.skills.githubImport'>,
  ) {
    yield* requireAgent(deps.sql, payload.agentId)
    if (payload.folders.length === 0) return yield* Effect.fail('choose at least one skill')
    return yield* withSkills(deps, payload.agentId, skills =>
      skills.importGitHubCommit(payload.repo, payload.commit, payload.folders).pipe(
        Effect.flatMap(() => wireList(skills)),
        Effect.mapError(skillError),
      ),
    )
  })

export const importSkillsFromAgent = (deps: HandlerDeps) =>
  Effect.fn('WebApi.importSkillsFromAgent')(function* (
    payload: RequestPayload<'agents.skills.importFromAgent'>,
  ) {
    yield* requireAgent(deps.sql, payload.agentId)
    yield* requireAgent(deps.sql, payload.fromAgentId)
    if (payload.names.length === 0) return yield* Effect.fail('choose at least one skill')
    return yield* withSkills(deps, payload.agentId, skills =>
      skills.importFromAgent(payload.fromAgentId, payload.names).pipe(
        Effect.flatMap(() => wireList(skills)),
        Effect.mapError(skillError),
      ),
    )
  })

export const readSkill = (deps: HandlerDeps) =>
  Effect.fn('WebApi.readSkill')(function* (payload: RequestPayload<'agents.skills.read'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    return yield* withSkills(deps, payload.agentId, skills =>
      skills.read(payload.name).pipe(
        Effect.map(detail => ({
          name: detail.skill.name,
          description: detail.skill.description,
          source: detail.skill.managed ? ('managed' as const) : ('detected' as const),
          content: detail.body,
          files: [...detail.files],
        })),
        Effect.mapError(skillError),
      ),
    )
  })

export const adoptSkill = (deps: HandlerDeps) =>
  Effect.fn('WebApi.adoptSkill')(function* (payload: RequestPayload<'agents.skills.adopt'>) {
    yield* requireAgent(deps.sql, payload.agentId)
    return yield* withSkills(deps, payload.agentId, skills =>
      skills.adopt(payload.name).pipe(
        Effect.flatMap(() => wireList(skills)),
        Effect.mapError(skillError),
      ),
    )
  })

export const skillsHandlers = (deps: HandlerDeps) => ({
  'agents.skills.list': listSkills(deps),
  'agents.skills.setMode': setSkillMode(deps),
  'agents.skills.remove': removeSkill(deps),
  'agents.skills.githubPreview': previewGithubSkills(deps),
  'agents.skills.githubImport': importGithubSkills(deps),
  'agents.skills.importFromAgent': importSkillsFromAgent(deps),
  'agents.skills.read': readSkill(deps),
  'agents.skills.adopt': adoptSkill(deps),
})
