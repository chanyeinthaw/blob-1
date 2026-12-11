import { BunServices } from '@effect/platform-bun'
import { ByteSize, Effect, FileSystem, Path, Schema } from 'effect'

import type { Image } from '../models/index.ts'
import type { Tool, ToolContext, ToolOutput } from '../toolkit/Tool.ts'
import { ToolError } from '../toolkit/Tool.ts'
import {
  decodeToolArguments,
  formatSize,
  invalid,
  ioError,
  MAX_BYTES,
  MAX_LINES,
  resolveExisting,
  utf8ByteLength,
} from './internal.ts'

const MAX_IMAGE_BYTES = 20 * 1024 * 1024

const ReadInput = Schema.Struct({
  path: Schema.String,
  offset: Schema.optionalKey(Schema.NullOr(Schema.Natural)),
  limit: Schema.optionalKey(Schema.NullOr(Schema.Natural)),
})

const readBytes = Effect.fn('Workspace.readBytes')(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  return yield* fs.readFile(path).pipe(Effect.mapError(ioError))
})

const decodeUtf8 = (bytes: Uint8Array) =>
  Effect.try({
    try: () => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
    catch: () => new ToolError({ message: 'stream did not contain valid UTF-8' }),
  })

const imageMime = Effect.fn('Workspace.imageMime')(function* (path: string) {
  const pathService = yield* Path.Path
  switch (pathService.extname(path).slice(1).toLowerCase()) {
    case 'png':
      return 'image/png'
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg'
    case 'gif':
      return 'image/gif'
    case 'webp':
      return 'image/webp'
    default:
      return undefined
  }
})

const head = (lines: ReadonlyArray<string>) => {
  let bytes = 0
  for (const [index, line] of lines.entries()) {
    if (index === MAX_LINES) return [index, false] as const
    bytes += utf8ByteLength(line) + (index > 0 ? 1 : 0)
    if (bytes > MAX_BYTES) return [index, true] as const
  }
  return [lines.length, false] as const
}

const readText = Effect.fn('Workspace.readText')(function* (
  workspace: string,
  path: string,
  offset: number | undefined,
  limit: number | undefined,
) {
  const resolved = yield* resolveExisting(workspace, path)
  const bytes = yield* readBytes(resolved)
  const content = yield* decodeUtf8(bytes)
  const lines = content.split('\n')
  const total = lines.length

  const start = Math.max((offset ?? 1) - 1, 0)
  if (start >= total) {
    return yield* invalid(`Offset ${start + 1} is beyond end of file (${total} lines total)`)
  }
  const end = limit === undefined ? total : Math.min(start + limit, total)
  const selected = lines.slice(start, end)

  const [kept, byBytes] = head(selected)
  const first = selected[0]
  if (kept === 0 && first !== undefined) {
    const line = start + 1
    return `[Line ${line} is ${formatSize(utf8ByteLength(first))}, exceeds ${formatSize(MAX_BYTES)} limit. Use bash: sed -n '${line}p' ${path} | head -c ${MAX_BYTES}]`
  }

  let output = selected.slice(0, kept).join('\n')
  const lastShown = start + kept
  if (kept < selected.length) {
    const limitNote = byBytes ? ` (${formatSize(MAX_BYTES)} limit)` : ''
    output += `\n\n[Showing lines ${start + 1}-${lastShown} of ${total}${limitNote}. Use offset=${lastShown + 1} to continue.]`
  } else if (end < total) {
    output += `\n\n[${total - end} more lines in file. Use offset=${end + 1} to continue.]`
  }
  return output
})

const readImage = Effect.fn('Workspace.readImage')(function* (
  workspace: string,
  path: string,
  mime: string,
) {
  const fs = yield* FileSystem.FileSystem
  const resolved = yield* resolveExisting(workspace, path)
  const metadata = yield* fs.stat(resolved).pipe(Effect.mapError(ioError))
  if (ByteSize.toNumberUnsafe(metadata.size) > MAX_IMAGE_BYTES) {
    return yield* invalid('Image exceeds 20 MiB')
  }
  const data = yield* readBytes(resolved)
  if (data.length > MAX_IMAGE_BYTES) {
    return yield* invalid('Image exceeds 20 MiB')
  }
  const image: Image = { mime, data }
  const output: ToolOutput = { content: `Read image file [${mime}]`, images: [image] }
  return output
})

const run = Effect.fn('Workspace.read.run')(function* (args: string, context: ToolContext) {
  const input = yield* decodeToolArguments('read', ReadInput, args)
  const mime = yield* imageMime(input.path)
  if (mime !== undefined) {
    return yield* readImage(context.workspace, input.path, mime)
  }
  const content = yield* readText(
    context.workspace,
    input.path,
    input.offset ?? undefined,
    input.limit ?? undefined,
  )
  const output: ToolOutput = { content }
  return output
}, Effect.provide(BunServices.layer))

export const readTool: Tool = {
  spec: {
    name: 'read',
    description:
      'Read a text or image file. Text output is truncated to 2000 lines or 50KB (whichever is hit first). Use offset/limit for large text files. When you need the full file, continue with offset until complete.',
    inputSchema:
      '{"type":"object","required":["path"],"properties":{"path":{"type":"string","description":"Path to the file to read (relative or absolute)"},"offset":{"type":"integer","minimum":1,"description":"Line number to start reading from (1-indexed)"},"limit":{"type":"integer","minimum":0,"description":"Maximum number of lines to read"}}}',
  },
  scopes: ['task'],
  run,
}
