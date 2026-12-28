import { Schema } from 'effect'
import { EmptyPayload, OkReply } from './shared.ts'

export const BackupConfigView = Schema.Struct({
  enabled: Schema.Boolean,
  endpoint: Schema.String,
  region: Schema.String,
  bucket: Schema.String,
  prefix: Schema.String,
  accessKeyId: Schema.String,
  hasSecretAccessKey: Schema.Boolean,
  pathStyle: Schema.Boolean,
  every: Schema.Finite,
  keep: Schema.Finite,
})
export type BackupConfigView = typeof BackupConfigView.Type

export const BackupStatusView = Schema.Struct({
  lastBackupAt: Schema.NullOr(Schema.Finite),
  lastBackupKey: Schema.NullOr(Schema.String),
  lastBackupSize: Schema.NullOr(Schema.Finite),
  lastError: Schema.NullOr(Schema.String),
})
export type BackupStatusView = typeof BackupStatusView.Type

export const BackupsPayload = Schema.Struct({
  config: Schema.NullOr(BackupConfigView),
  status: BackupStatusView,
})
export type BackupsPayload = typeof BackupsPayload.Type

export const BackupRunReply = Schema.Struct({
  key: Schema.String,
  size: Schema.Finite,
  databases: Schema.Finite,
  pruned: Schema.Finite,
  pruneError: Schema.NullOr(Schema.String),
})
export type BackupRunReply = typeof BackupRunReply.Type

export const BackupObject = Schema.Struct({
  key: Schema.String,
  size: Schema.Finite,
  lastModified: Schema.NullOr(Schema.String),
})
export type BackupObject = typeof BackupObject.Type

export const backupRequests = {
  'backups.get': { request: EmptyPayload, reply: BackupsPayload },
  'backups.set': {
    request: Schema.Struct({
      enabled: Schema.Boolean,
      endpoint: Schema.String,
      region: Schema.String,
      bucket: Schema.String,
      prefix: Schema.String,
      accessKeyId: Schema.String,
      secretAccessKey: Schema.optional(Schema.String),
      pathStyle: Schema.Boolean,
      every: Schema.Finite,
      keep: Schema.Finite,
    }),
    reply: OkReply,
  },
  'backups.disable': { request: EmptyPayload, reply: OkReply },
  'backups.run': { request: EmptyPayload, reply: BackupRunReply },
  /** Whether the owner's files are copied to the storage as well. */
  'backups.copying': { request: EmptyPayload, reply: Schema.Struct({ enabled: Schema.Boolean }) },
  'backups.setCopying': { request: Schema.Struct({ enabled: Schema.Boolean }), reply: OkReply },
  'backups.list': {
    request: EmptyPayload,
    reply: Schema.Struct({ objects: Schema.Array(BackupObject) }),
  },
} as const
