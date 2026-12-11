import { ByteSize, Effect, FileSystem, Path, Schema } from 'effect'

import type { OutboundFile } from '@blob-1/plugin-protocol'

import { MessengersError } from './types.ts'

const MAX_SEND_FILE_BYTES = 10 * 1024 * 1024
const MAX_SEND_TOTAL_BYTES = 25 * 1024 * 1024

const display = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

const messengerError = (message: string) => new MessengersError({ message })

const encodeFileData = Schema.encodeEffect(Schema.Uint8ArrayFromBase64)

const attachError = (rawPath: string, cause: unknown) =>
  messengerError(`cannot attach '${rawPath}': ${display(cause)}`)

const parseRelativeSegments = (raw: string) => {
  if (raw === '') throw new Error('path must not be empty')
  if (raw === '.' || raw.endsWith('/') || raw.endsWith('/.')) {
    throw new Error('path must name a file, not a directory')
  }
  return raw
}

const openWorkspaceFile = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  paths: Path.Path,
  workspace: string,
  rawPath: string,
) {
  const root = yield* fs
    .realPath(workspace)
    .pipe(Effect.mapError(cause => attachError(rawPath, cause)))
  const rawSegments = yield* Effect.try({
    try: () => parseRelativeSegments(rawPath),
    catch: cause => attachError(rawPath, cause),
  })
  if (paths.isAbsolute(rawSegments)) {
    return yield* attachError(rawPath, new Error('path must be relative to the workspace'))
  }
  if (rawSegments.includes('\0')) {
    return yield* attachError(rawPath, new Error('path must not contain null bytes'))
  }
  const segments: Array<string> = []
  for (const segment of rawSegments.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      return yield* attachError(rawPath, new Error('path must stay inside the workspace'))
    }
    segments.push(segment)
  }
  if (segments.length === 0) {
    return yield* attachError(rawPath, new Error('path must name a file'))
  }

  let directory = root
  for (const segment of segments.slice(0, -1)) {
    directory = paths.join(directory, segment)
    const metadata = yield* fs
      .lstat(directory)
      .pipe(Effect.mapError(cause => attachError(rawPath, cause)))
    if (metadata.type !== 'Directory') {
      return yield* attachError(rawPath, new Error('path must stay inside the workspace'))
    }
  }

  const target = paths.join(directory, segments[segments.length - 1] ?? '')
  const handle = yield* fs
    .open(target, { flag: 'r', noFollow: true })
    .pipe(Effect.mapError(cause => attachError(rawPath, cause)))
  const metadata = yield* handle.stat.pipe(Effect.mapError(cause => attachError(rawPath, cause)))
  if (metadata.type !== 'File') {
    return yield* attachError(rawPath, new Error('not a regular file'))
  }
  return handle
})

const readOne = Effect.fnUntraced(function* (
  workspace: string,
  rawPath: string,
  totalBytes: number,
) {
  const fs = yield* FileSystem.FileSystem
  const paths = yield* Path.Path
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* openWorkspaceFile(fs, paths, workspace, rawPath)
      const metadata = yield* handle.stat.pipe(
        Effect.mapError(cause => messengerError(`cannot stat '${rawPath}': ${display(cause)}`)),
      )
      const size = ByteSize.toBigInt(metadata.size)
      if (size > BigInt(MAX_SEND_FILE_BYTES)) {
        return yield* messengerError(
          `file '${rawPath}' exceeds ${MAX_SEND_FILE_BYTES / (1024 * 1024)} MiB limit`,
        )
      }
      if (BigInt(totalBytes) + size > BigInt(MAX_SEND_TOTAL_BYTES)) {
        return yield* messengerError(
          `total attachment size exceeds ${MAX_SEND_TOTAL_BYTES / (1024 * 1024)} MiB limit`,
        )
      }
      const readLimit = Math.min(MAX_SEND_FILE_BYTES, MAX_SEND_TOTAL_BYTES - totalBytes)
      const buffer = new Uint8Array(readLimit + 1)
      let offset = 0
      while (offset < buffer.length) {
        const bytesRead = yield* handle
          .read(buffer.subarray(offset), { position: BigInt(offset) })
          .pipe(
            Effect.mapError(cause => messengerError(`cannot read '${rawPath}': ${display(cause)}`)),
          )
        if (bytesRead === 0) break
        offset += bytesRead
      }
      const data = buffer.slice(0, offset)
      if (data.length > MAX_SEND_FILE_BYTES) {
        return yield* messengerError(
          `file '${rawPath}' exceeds ${MAX_SEND_FILE_BYTES / (1024 * 1024)} MiB limit`,
        )
      }
      if (totalBytes + data.length > MAX_SEND_TOTAL_BYTES) {
        return yield* messengerError(
          `total attachment size exceeds ${MAX_SEND_TOTAL_BYTES / (1024 * 1024)} MiB limit`,
        )
      }
      const name = paths.basename(rawPath)
      if (name === '') return yield* messengerError(`invalid file name in '${rawPath}'`)
      const encoded = yield* encodeFileData(data).pipe(
        Effect.mapError(error => messengerError(`cannot encode '${rawPath}': ${error.message}`)),
      )
      return {
        file: { name, data: encoded } satisfies OutboundFile,
        bytes: data.length,
      }
    }),
  )
})

export const readOutboundFiles = Effect.fn('Messengers.readOutboundFiles')(function* (
  workspace: string,
  paths: ReadonlyArray<string>,
) {
  const files: Array<OutboundFile> = []
  let totalBytes = 0
  for (const path of paths) {
    const read = yield* readOne(workspace, path, totalBytes)
    totalBytes += read.bytes
    files.push(read.file)
  }
  return files
})
