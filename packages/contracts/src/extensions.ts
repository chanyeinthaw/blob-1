import { Schema } from 'effect'
import { MiniApp } from './miniApps.ts'
import { OkReply } from './shared.ts'

export const ExtensionKind = Schema.Literals(['local', 'remote', 'thread', 'ui'])
export type ExtensionKind = typeof ExtensionKind.Type

export const ExtensionOrigin = Schema.Literals(['builtin', 'agent'])
export type ExtensionOrigin = typeof ExtensionOrigin.Type

export const ExtensionState = Schema.Literals([
  'ready',
  'disabled',
  'waiting_for_secrets',
  'online',
  'starting',
  'stopped',
  'offline',
])
export type ExtensionState = typeof ExtensionState.Type

export const ExtensionItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: ExtensionKind,
  origin: ExtensionOrigin,
  command: Schema.NullOr(Schema.String),
  args: Schema.Array(Schema.String),
  cwd: Schema.NullOr(Schema.String),
  enabled: Schema.Boolean,
  autoRestart: Schema.Boolean,
  httpEnabled: Schema.Boolean,
  allowedSecrets: Schema.Array(Schema.String),
  lastSeen: Schema.NullOr(Schema.Finite),
  createdAt: Schema.Finite,
  state: ExtensionState,
  connected: Schema.Boolean,
  home: Schema.Boolean,
  processRunning: Schema.Boolean,
  missingSecrets: Schema.Array(Schema.String),
  unauthorizedSecrets: Schema.Array(Schema.String),
  tools: Schema.Array(Schema.String),
  app: Schema.optional(MiniApp),
  appError: Schema.optional(Schema.String),
  chatWindow: Schema.optional(Schema.Struct({ message: Schema.Int, title: Schema.NonEmptyString })),
})
export type ExtensionItem = typeof ExtensionItem.Type

export const ExtensionsPayload = Schema.Struct({
  publicUrl: Schema.NullOr(Schema.String),
  extensions: Schema.Array(ExtensionItem),
})
export type ExtensionsPayload = typeof ExtensionsPayload.Type

export const ExtensionRegisterReply = Schema.Struct({
  id: Schema.String,
  token: Schema.NullOr(Schema.String),
})
export type ExtensionRegisterReply = typeof ExtensionRegisterReply.Type

export const ExtensionLogsReply = Schema.Struct({
  lines: Schema.Array(Schema.String),
})
export type ExtensionLogsReply = typeof ExtensionLogsReply.Type

export const ExtensionTokenReply = Schema.Struct({
  token: Schema.String,
})
export type ExtensionTokenReply = typeof ExtensionTokenReply.Type

export const ExtensionCloneReply = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
})
export type ExtensionCloneReply = typeof ExtensionCloneReply.Type

export const extensionRequests = {
  'extensions.list': {
    request: Schema.Struct({ icons: Schema.optional(Schema.Boolean) }),
    reply: ExtensionsPayload,
  },
  'extensions.register': {
    request: Schema.Struct({
      id: Schema.String,
      name: Schema.optional(Schema.String),
      kind: ExtensionKind,
      command: Schema.optional(Schema.String),
      args: Schema.optional(Schema.Array(Schema.String)),
      cwd: Schema.optional(Schema.String),
      autoRestart: Schema.optional(Schema.Boolean),
      httpEnabled: Schema.optional(Schema.Boolean),
      allowedSecrets: Schema.optional(Schema.Array(Schema.String)),
    }),
    reply: ExtensionRegisterReply,
  },
  'extensions.start': { request: Schema.Struct({ id: Schema.String }), reply: OkReply },
  'extensions.stop': { request: Schema.Struct({ id: Schema.String }), reply: OkReply },
  'extensions.restart': { request: Schema.Struct({ id: Schema.String }), reply: OkReply },
  'extensions.remove': { request: Schema.Struct({ id: Schema.String }), reply: OkReply },
  'extensions.logs': {
    request: Schema.Struct({ id: Schema.String, lines: Schema.optional(Schema.Finite) }),
    reply: ExtensionLogsReply,
  },
  'extensions.setSecrets': {
    request: Schema.Struct({ id: Schema.String, secrets: Schema.Array(Schema.String) }),
    reply: OkReply,
  },
  'extensions.setHttp': {
    request: Schema.Struct({ id: Schema.String, enabled: Schema.Boolean }),
    reply: OkReply,
  },
  'extensions.rotateToken': {
    request: Schema.Struct({ id: Schema.String }),
    reply: ExtensionTokenReply,
  },
  'extensions.clone': {
    request: Schema.Struct({
      id: Schema.String,
      target: Schema.String,
      name: Schema.optional(Schema.String),
    }),
    reply: ExtensionCloneReply,
  },
} as const
