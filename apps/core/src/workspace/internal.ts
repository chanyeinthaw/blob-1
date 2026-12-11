import { Effect, FileSystem, Path, Predicate, Schema } from 'effect'

import { ToolError } from '../toolkit/Tool.ts'

export const MAX_LINES = 2_000
export const MAX_BYTES = 50 * 1024
const TAIL_KEEP_BYTES = 2 * MAX_BYTES
const TAIL_TRIM_AT = 4 * MAX_BYTES

const textEncoder = new TextEncoder()

export const utf8ByteLength = (text: string) => textEncoder.encode(text).length

export const formatSize = (bytes: number) => {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`
}

export const invalid = (message: string) => new ToolError({ message })

export const notFound = (path: string) => new ToolError({ message: `File not found: ${path}` })

export const ioError = (cause: unknown) =>
  new ToolError({
    message:
      Predicate.isObject(cause) && 'message' in cause && Predicate.isString(cause.message)
        ? cause.message
        : String(cause),
  })

export const joinWorkspacePath = Effect.fn('Workspace.joinWorkspacePath')(function* (
  workspace: string,
  path: string,
) {
  const pathService = yield* Path.Path
  if (pathService.isAbsolute(path)) return path
  return workspace.endsWith('/') ? `${workspace}${path}` : `${workspace}/${path}`
})

export const resolveExisting = Effect.fn('Workspace.resolveExisting')(function* (
  workspace: string,
  path: string,
) {
  const fs = yield* FileSystem.FileSystem
  const joined = yield* joinWorkspacePath(workspace, path)
  return yield* fs.realPath(joined).pipe(Effect.mapError(() => notFound(path)))
})

export const decodeToolArguments = <S extends Schema.Constraint>(
  name: string,
  schema: S,
  args: string,
) =>
  Schema.decodeEffect(Schema.fromJsonString(schema), { onExcessProperty: 'error' })(args).pipe(
    Effect.mapError(
      error => new ToolError({ message: `Invalid arguments for tool "${name}": ${error.message}` }),
    ),
  )

const trimOutputText = (decoded: string, trimmed: boolean) => {
  let text = decoded
  if (trimmed) {
    const newline = text.indexOf('\n')
    text = newline === -1 ? text : text.slice(newline + 1)
  }
  return text.endsWith('\n') ? text.slice(0, -1) : text
}

const countKeptLines = (lines: ReadonlyArray<string>) => {
  let bytes = 0
  let kept = 0
  let byBytes = false
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (kept === MAX_LINES) break
    const line = lines[index]
    if (line === undefined) break
    bytes += utf8ByteLength(line) + (kept > 0 ? 1 : 0)
    if (bytes > MAX_BYTES) {
      byBytes = true
      break
    }
    kept += 1
  }
  return { kept, byBytes }
}

const renderOverflowingLine = (line: string, total: number) => {
  const shown = utf8Tail(line, MAX_BYTES)
  return `${shown}\n\n[Showing last ${formatSize(utf8ByteLength(shown))} of line ${total} (line is ${formatSize(utf8ByteLength(line))}).]`
}

export class Output {
  private tail = new Uint8Array()
  private trimmed = false
  private newlines = 0
  private last: number | undefined

  push(chunk: Uint8Array) {
    for (const byte of chunk) {
      if (byte === 10) this.newlines += 1
    }
    if (chunk.length > 0) this.last = chunk[chunk.length - 1]
    const combined = new Uint8Array(this.tail.length + chunk.length)
    combined.set(this.tail)
    combined.set(chunk, this.tail.length)
    this.tail =
      combined.length > TAIL_TRIM_AT ? combined.slice(combined.length - TAIL_KEEP_BYTES) : combined
    if (combined.length > TAIL_TRIM_AT) this.trimmed = true
  }

  private totalLines() {
    return this.newlines + (this.last !== undefined && this.last !== 10 ? 1 : 0)
  }

  render() {
    const text = trimOutputText(
      new TextDecoder('utf-8', { ignoreBOM: true }).decode(this.tail),
      this.trimmed,
    )
    if (text === '') return ''

    const lines = text.split('\n')
    const total = this.totalLines()
    const { kept, byBytes } = countKeptLines(lines)
    if (kept === lines.length && !this.trimmed) return text
    if (kept === 0) return renderOverflowingLine(lines[lines.length - 1] ?? '', total)

    const limitNote = byBytes ? ` (${formatSize(MAX_BYTES)} limit)` : ''
    return `${lines.slice(lines.length - kept).join('\n')}\n\n[Showing lines ${total - kept + 1}-${total} of ${total}${limitNote}.]`
  }
}

const utf8Tail = (text: string, maxBytes: number) => {
  const bytes = textEncoder.encode(text)
  if (bytes.length <= maxBytes) return text
  let start = bytes.length - maxBytes
  while (start < bytes.length) {
    const byte = bytes[start]
    if (byte === undefined || (byte & 0xc0) !== 0x80) break
    start += 1
  }
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.slice(start))
}
