import { Schema } from 'effect'
import { WebAttachment, WebAttachmentId } from './chat.ts'
import { EmptyPayload, OkReply } from './shared.ts'

/** One of the owner's files: what they sent, and what the agent made for them. */
export const StoredFile = Schema.Struct({
  id: WebAttachmentId,
  name: Schema.NonEmptyString,
  size: Schema.Finite,
  mime: Schema.String,
  source: Schema.Literals(['you', 'agent']),
  createdAt: Schema.Finite,
  /** What the agent says is in it. Empty until it was read. */
  about: Schema.String,
  isPublic: Schema.Boolean,
  isCopied: Schema.Boolean,
})
export type StoredFile = typeof StoredFile.Type

/** Where a file came up. `ref` is the id of the message or the task. */
export const FileUse = Schema.Struct({
  kind: Schema.Literals(['message', 'inbox', 'task']),
  ref: Schema.String,
  title: Schema.String,
  at: Schema.Finite,
  threadId: Schema.NullOr(Schema.Int),
})
export type FileUse = typeof FileUse.Type

export const FileDetail = Schema.Struct({
  file: StoredFile,
  /** Pairs of a name and a value. */
  facts: Schema.Array(Schema.Array(Schema.String)),
  uses: Schema.Array(FileUse),
  /** The public link, while there is one. */
  url: Schema.NullOr(Schema.String),
  isRead: Schema.Boolean,
})
export type FileDetail = typeof FileDetail.Type

export const FilesPage = Schema.Struct({
  files: Schema.Array(StoredFile),
  hasMore: Schema.Boolean,
})
export type FilesPage = typeof FilesPage.Type

/** The answer to each piece of an upload to `/api/files`. `file` is there once all have arrived. */
export const UploadStep = Schema.Struct({
  upload: Schema.String,
  at: Schema.Finite,
  file: Schema.optional(WebAttachment),
})
export type UploadStep = typeof UploadStep.Type

const One = Schema.Struct({ id: WebAttachmentId })

export const fileRequests = {
  /** Newest first. */
  'files.list': {
    request: Schema.Struct({
      words: Schema.optional(Schema.String),
      source: Schema.optional(Schema.Literals(['you', 'agent'])),
      isPublic: Schema.optional(Schema.Boolean),
      limit: Schema.optional(Schema.Int),
    }),
    reply: FilesPage,
  },
  'files.get': { request: One, reply: FileDetail },
  'files.publish': { request: One, reply: Schema.Struct({ url: Schema.String }) },
  'files.unpublish': { request: One, reply: OkReply },
  'files.delete': { request: One, reply: OkReply },
  /** Has the utility model describe the file once more. */
  'files.describe': { request: One, reply: OkReply },
  /** Whether the agent reads new files with the utility model. */
  'files.reading': { request: EmptyPayload, reply: Schema.Struct({ enabled: Schema.Boolean }) },
  'files.setReading': { request: Schema.Struct({ enabled: Schema.Boolean }), reply: OkReply },
} as const
