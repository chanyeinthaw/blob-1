import { Schema } from 'effect'
import { EmptyPayload, OkReply } from './shared.ts'

export const SkillMode = Schema.Literals(['both', 'chat', 'task', 'off'])
export type SkillMode = typeof SkillMode.Type

export const BotSkillMode = SkillMode
export type BotSkillMode = SkillMode

export const BotSkill = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  folder: Schema.String,
  source: Schema.Literals(['managed', 'detected']),
  mode: SkillMode,
  /** Whether its whole text is in the instructions, for whoever may use it. */
  always: Schema.Boolean,
})
export type BotSkill = typeof BotSkill.Type

export const BotSkillDetail = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  source: Schema.Literals(['managed', 'detected']),
  content: Schema.String,
  files: Schema.Array(Schema.String),
})
export type BotSkillDetail = typeof BotSkillDetail.Type

export const SkillsPayload = Schema.Struct({
  skills: Schema.Array(BotSkill),
})
export type SkillsPayload = typeof SkillsPayload.Type

export const GithubSkillPreview = Schema.Struct({
  folder: Schema.String,
  name: Schema.String,
  description: Schema.String,
  files: Schema.Finite,
  bytes: Schema.Finite,
  conflict: Schema.NullOr(Schema.Literals(['managed', 'detected'])),
})
export type GithubSkillPreview = typeof GithubSkillPreview.Type

export const GithubSkillsPreview = Schema.Struct({
  repo: Schema.String,
  commit: Schema.String,
  path: Schema.String,
  skills: Schema.Array(GithubSkillPreview),
})
export type GithubSkillsPreview = typeof GithubSkillsPreview.Type

export const skillRequests = {
  'skills.list': { request: EmptyPayload, reply: SkillsPayload },
  'skills.read': { request: Schema.Struct({ name: Schema.String }), reply: BotSkillDetail },
  'skills.adopt': {
    request: Schema.Struct({ name: Schema.String }),
    reply: Schema.Struct({ name: Schema.String }),
  },
  'skills.remove': { request: Schema.Struct({ name: Schema.String }), reply: OkReply },
  'skills.setMode': {
    request: Schema.Struct({ name: Schema.String, mode: SkillMode }),
    reply: OkReply,
  },
  'skills.setAlways': {
    request: Schema.Struct({ name: Schema.String, enabled: Schema.Boolean }),
    reply: OkReply,
  },
  'skills.githubPreview': {
    request: Schema.Struct({ url: Schema.String, path: Schema.String }),
    reply: GithubSkillsPreview,
  },
  'skills.githubImport': {
    request: Schema.Struct({
      repo: Schema.String,
      commit: Schema.String,
      folders: Schema.Array(Schema.String),
    }),
    reply: Schema.Struct({ imported: Schema.Array(Schema.String) }),
  },
} as const
