import { Schema } from 'effect'
import { Surface } from './chat.ts'
import { EmptyPayload } from './shared.ts'

const panel = Schema.Struct({
  id: Schema.NonEmptyString,
  ui: Surface,
  message: Schema.Int,
})
export type Panel = typeof panel.Type
export const WorkspaceState = Schema.Struct({
  active: Schema.NullOr(Schema.String),
  panels: Schema.Array(panel),
})
export type WorkspaceState = typeof WorkspaceState.Type
export const WorkspaceCommand = Schema.Struct({
  action: Schema.Literals(['open', 'close', 'focus', 'reorder', 'rename']),
  id: Schema.optional(Schema.NonEmptyString),
  message: Schema.optional(Schema.Int),
  ui: Schema.optional(Surface),
  title: Schema.optional(Schema.NonEmptyString),
  scope: Schema.optional(Schema.Literals(['others', 'right', 'all'])),
  order: Schema.optional(Schema.Array(Schema.NonEmptyString)),
})
export type WorkspaceCommand = typeof WorkspaceCommand.Type
export const workspaceRequests = {
  'workspace.get': { request: EmptyPayload, reply: WorkspaceState },
  'workspace.apply': { request: WorkspaceCommand, reply: WorkspaceState },
} as const
