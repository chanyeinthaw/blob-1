import { Effect, FileSystem, Path, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import { HttpServerRequest as Request, HttpServerResponse as Response } from 'effect/http'
import { WebAttachmentId, type WebAttachment } from '@blob-1/contracts'
import { Settings, problem } from '@blob-1/shared'

const maxSendFiles = 10
const maxFileBytes = 10 * 1024 * 1024
const maxTotalBytes = 25 * 1024 * 1024
const emptyStrings: readonly string[] = []
const inlineImageFormats = new Set(['jpeg', 'png', 'webp', 'gif'])
const decodeStringArray = Schema.decodeUnknownEffect(Schema.Array(Schema.NonEmptyString))
const decodeAttachmentId = Schema.decodeUnknownEffect(WebAttachmentId)

export interface ReadOutboundFile {
  readonly name: string
  readonly data: Uint8Array
  readonly size: number
  readonly mime: string
}

export type EncodedOutboundFile = {
  readonly name: string
  readonly data_base64: string
}

export const decodeOptionalStrings = (value: Schema.Json | undefined, label: string) =>
  value === undefined
    ? Effect.succeed(emptyStrings)
    : decodeStringArray(value).pipe(
        Effect.mapError(e => problem('Invalid ' + label + ': ' + e.message)),
      )

const readWorkspaceFile = Effect.fn('Messenger.readFile')(function* (
  workspace: string,
  prefix: string,
  raw: string,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const candidate = path.resolve(workspace, raw)
  const resolved = yield* fs
    .realPath(candidate)
    .pipe(Effect.mapError(() => problem('Cannot attach file: ' + raw)))
  if (resolved !== workspace && !resolved.startsWith(prefix))
    return yield* problem('File path must stay within workspace: ' + raw)
  const info = yield* fs
    .stat(resolved)
    .pipe(Effect.mapError(() => problem('Cannot stat file: ' + raw)))
  if (info.type !== 'File') return yield* problem('Attachment must be a regular file: ' + raw)
  const size = Number(info.size)
  if (size > maxFileBytes) return yield* problem('File exceeds 10 MiB limit: ' + raw)
  const data = yield* fs
    .readFile(resolved)
    .pipe(Effect.mapError(() => problem('Cannot read file: ' + raw)))
  const rawMime = Bun.file(resolved).type.split(';')[0]?.trim()
  return {
    name: path.basename(resolved),
    data,
    size,
    mime: rawMime || 'application/octet-stream',
  } satisfies ReadOutboundFile
})

export const readOutboundFiles = Effect.fn('Messenger.readFiles')(function* (
  paths: readonly string[],
) {
  const files: ReadOutboundFile[] = []
  if (!paths.length) return files
  if (paths.length > maxSendFiles)
    return yield* problem('At most ' + maxSendFiles + ' files can be attached')
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const workspace = yield* fs.realPath((yield* Settings).workspace)
  const prefix = workspace.endsWith(path.sep) ? workspace : workspace + path.sep
  let total = 0
  for (const raw of paths) {
    const file = yield* readWorkspaceFile(workspace, prefix, raw)
    total += file.size
    if (total > maxTotalBytes) return yield* problem('Total attachments exceed 25 MiB limit')
    files.push(file)
  }
  return files
})

export const encodeOutboundFiles = (files: readonly ReadOutboundFile[]) =>
  files.map(file => ({
    name: file.name,
    data_base64: Base64.encode(file.data),
  }))

const filesLocation = Effect.gen(function* () {
  return (yield* Path.Path).join((yield* Settings).dataDir, 'docs', 'files')
})

const detectImageFormat = (data: Uint8Array) =>
  Effect.tryPromise({
    try: () => new Bun.Image(data).metadata(),
    catch: () => null,
  }).pipe(
    Effect.map(meta => (meta && inlineImageFormats.has(meta.format) ? meta.format : null)),
    Effect.orElseSucceed(() => null),
  )

export const storeAttachments = Effect.fn('Files.store')(function* (
  files: readonly ReadOutboundFile[],
) {
  const stored: WebAttachment[] = []
  if (!files.length) return stored
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dir = yield* filesLocation
  yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 })
  for (const file of files) {
    const format = yield* detectImageFormat(file.data)
    const hash = new Bun.CryptoHasher('sha256').update(file.data).digest('hex').slice(0, 32)
    const id = hash + '.' + (format ?? 'bin')
    const target = path.join(dir, id)
    if (!(yield* fs.exists(target))) yield* fs.writeFile(target, file.data, { mode: 0o600 })
    stored.push({
      id,
      name: file.name,
      size: file.size,
      mime: format ? 'image/' + format : file.mime,
    })
  }
  return stored
})

const sanitizeDownloadName = (raw: string | null, fallback: string) => {
  const base = (raw ?? fallback).replaceAll('\\', '/').split('/').pop() ?? ''
  const cleaned = base
    .replace(/[\r\n"]/g, '')
    .replace(/[^\x20-\x7e]/g, '_')
    .trim()
  return cleaned || fallback
}

export const fileRoute = Effect.fn('Files.route')(function* (pathname: string, url: URL) {
  const req = yield* Request.HttpServerRequest
  if (req.method !== 'GET') return Response.empty({ status: 405 })
  const id = yield* decodeAttachmentId(pathname.slice('/api/files/'.length))
  const ext = id.split('.')[1] ?? 'bin'
  const file = (yield* Path.Path).join(yield* filesLocation, id)
  const download = url.searchParams.get('download') === '1'
  if (!download && inlineImageFormats.has(ext)) {
    return yield* Response.file(file, {
      contentType: 'image/' + ext,
      headers: {
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
      },
    })
  }
  const filename = sanitizeDownloadName(url.searchParams.get('name'), id)
  return yield* Response.file(file, {
    contentType: 'application/octet-stream',
    headers: {
      'cache-control': 'private, no-store',
      'content-disposition': `attachment; filename="${filename}"`,
      'x-content-type-options': 'nosniff',
    },
  })
})
