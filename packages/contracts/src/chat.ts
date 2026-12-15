import { Schema } from 'effect'
import { MiniAppSurface } from './miniApps.ts'
import { OkReply } from './shared.ts'

export const builtins = [
  'Launchpad',
  'Providers',
  'ModelCatalog',
  'ModelRoles',
  'General',
  'Schedules',
  'Skills',
  'Secrets',
  'Extensions',
  'MCP',
  'Backups',
] as const
export const BuiltinSurface = Schema.Literals(builtins)
export type BuiltinSurface = typeof BuiltinSurface.Type
export const Surface = Schema.Union([
  MiniAppSurface,
  Schema.Struct({
    component: BuiltinSurface,
    enabled: Schema.optional(Schema.Boolean),
    extension: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    component: Schema.Literal('OpenUI'),
    title: Schema.NonEmptyString.check(Schema.isMaxLength(100)),
    storage: Schema.optional(Schema.NonEmptyString),
    display: Schema.optional(Schema.Literals(['inline', 'tab', 'window'])),
  }),
])
export type Surface = typeof Surface.Type
export const SecretRequestSurface = Schema.Struct({
  component: Schema.Literal('SecretRequest'),
  request: Schema.String,
  name: Schema.String,
  label: Schema.String,
})
export const ChatSurface = Schema.Union([Surface, SecretRequestSurface])
export type ChatSurface = typeof ChatSurface.Type

export const ChatImage = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{16}\.(?:jpeg|png|webp|gif)$/),
)
export const maxChatImages = 20
const images = Schema.optional(Schema.Array(ChatImage).check(Schema.isMaxLength(maxChatImages)))
export const ChatMessage = Schema.Struct({
  id: Schema.Finite,
  bot: Schema.Boolean,
  images,
  ui: Schema.optional(ChatSurface),
  text: Schema.String,
  group: Schema.optional(Schema.NullOr(Schema.String)),
  createdAt: Schema.Finite,
})
export type ChatMessage = typeof ChatMessage.Type

export const ChatPage = Schema.Struct({
  messages: Schema.Array(ChatMessage),
  hasMore: Schema.Boolean,
  working: Schema.Boolean,
  workingTasks: Schema.optional(Schema.Finite),
  typingUntil: Schema.NullOr(Schema.Finite),
})
export type ChatPage = typeof ChatPage.Type

export const chatRequests = {
  'chat.history': {
    request: Schema.Struct({
      before: Schema.optional(Schema.Finite),
      limit: Schema.optional(Schema.Finite),
    }),
    reply: ChatPage,
  },
  'chat.surface': {
    request: Schema.Struct({ id: Schema.Int }),
    reply: Schema.Struct({ content: Schema.String, storage: Schema.NonEmptyString }),
  },
  'chat.invoke': {
    request: Schema.Struct({
      id: Schema.Int,
      method: Schema.Literals(['kv.get', 'kv.list', 'kv.set', 'kv.delete', 'query', 'mutation']),
      args: Schema.JsonObject,
    }),
    reply: Schema.Json,
  },
  'chat.send': {
    request: Schema.Struct({ text: Schema.String, images }),
    reply: OkReply,
  },
} as const
