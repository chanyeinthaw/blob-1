/* oxlint-disable eslint/complexity -- The tool handlers and byte-budgeted search formatter are intentionally ported branch-for-branch from Rust. */
/* oxlint-disable anti-slop/no-runtime-typeof -- model tool arguments arrive as arbitrary JSON and must be validated at this boundary. */
/* oxlint-disable anti-slop/no-unknown-parameters -- model tool arguments arrive as arbitrary JSON before boundary validation. */
/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- MCP arguments are the protocol-defined arbitrary JSON object. */
import type {
  CallToolResult,
  ContentBlock,
  ResourceContents,
  Tool,
} from '@modelcontextprotocol/sdk/types.js'
import { Context, Effect, Layer, Predicate, Result, Schema } from 'effect'
import { Base64 } from 'effect/encoding'

import { McpPool } from './pool.ts'

const SEARCH_PAGE_SIZE = 10
const SEARCH_PAGE_MAX_BYTES = 32 * 1024
const encoder = new TextEncoder()

export interface McpImage {
  readonly mime: string
  readonly data: Uint8Array
}

interface McpToolOutcome {
  readonly content: string
  readonly images: ReadonlyArray<McpImage>
}

interface McpToolSpec {
  readonly name: string
  readonly description: string
  readonly inputSchema: string
}

class McpToolError extends Schema.TaggedError<McpToolError, { readonly brand: unique symbol }>()(
  'McpToolError',
  {
    message: Schema.String,
  },
) {}

const fail = (message: string) => new McpToolError({ message })

const isMcpToolError = Schema.is(McpToolError)

const asToolError = (cause: unknown) =>
  isMcpToolError(cause) ? cause : fail(cause instanceof Error ? cause.message : String(cause))

const builtins: ReadonlyArray<McpToolSpec> = [
  {
    name: 'mcp_search',
    description:
      'Search tools provided by enabled MCP servers. Returns up to 10 matching tools per page with server, tool name, description, and JSON input schema (use offset to view additional pages); call tools with mcp_execute.',
    inputSchema:
      '{"type":"object","properties":{"server":{"type":"string","description":"MCP server id; omit to search all enabled servers"},"query":{"type":"string","description":"Keywords matched against tool names and descriptions; omit to list tools"},"offset":{"type":"integer","minimum":0,"description":"Zero-based match offset for pagination (default 0)"}}}',
  },
  {
    name: 'mcp_execute',
    description:
      'Execute a tool exposed by an enabled MCP server. Use mcp_search first to discover server id, tool name, and required arguments.',
    inputSchema:
      '{"type":"object","properties":{"server":{"type":"string","description":"MCP server id"},"tool":{"type":"string","description":"Exact MCP tool name from mcp_search"},"arguments":{"type":"object","description":"Tool input arguments as a JSON object"}},"required":["server","tool"]}',
  },
  {
    name: 'mcp_resources',
    description:
      'List resources and resource templates exposed by MCP servers. Filter by server id and/or query words.',
    inputSchema:
      '{"type":"object","properties":{"server":{"type":"string","description":"MCP server id; omit to search all enabled servers"},"query":{"type":"string"}}}',
  },
  {
    name: 'mcp_read',
    description: 'Read an MCP resource by URI.',
    inputSchema:
      '{"type":"object","properties":{"server":{"type":"string","description":"MCP server id"},"uri":{"type":"string","description":"Resource URI"}},"required":["server","uri"]}',
  },
  {
    name: 'mcp_prompts',
    description:
      'List prompts exposed by MCP servers with their arguments. Filter by server id and/or query words.',
    inputSchema:
      '{"type":"object","properties":{"server":{"type":"string","description":"MCP server id; omit to search all enabled servers"},"query":{"type":"string"}}}',
  },
  {
    name: 'mcp_prompt',
    description: 'Fetch an MCP prompt. Returns its messages as text.',
    inputSchema:
      '{"type":"object","properties":{"server":{"type":"string","description":"MCP server id"},"name":{"type":"string","description":"Prompt name"},"arguments":{"type":"object","description":"Prompt arguments as a JSON object"}},"required":["server","name"]}',
  },
]

const byteLength = (text: string) => encoder.encode(text).length

const clipUtf8 = (text: string, maxBytes: number) => {
  if (byteLength(text) <= maxBytes) return text
  let used = 0
  let out = ''
  for (const char of text) {
    const length = byteLength(char)
    if (used + length > maxBytes) break
    used += length
    out += char
  }
  return out
}

const words = (text: string) => text.toLowerCase().split(/\s+/).filter(Boolean)

const stringArg = (argumentsObject: Readonly<Record<string, unknown>>, name: string) => {
  const value = argumentsObject[name]
  return typeof value === 'string' ? value : undefined
}

const required = (argumentsObject: Readonly<Record<string, unknown>>, name: string) => {
  const value = stringArg(argumentsObject, name)
  if (value === undefined) throw fail(`missing '${name}'`)
  return value
}

const decodeImage = (mime: string, base64Data: string) => {
  if (
    base64Data.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(base64Data) ||
    (base64Data.indexOf('=') >= 0 && !/=+$/.test(base64Data.slice(-2)))
  ) {
    return undefined
  }
  const decoded = Base64.decode(base64Data)
  return Result.isSuccess(decoded) ? decoded.success : undefined
}

const pushImage = (images: Array<McpImage>, mime: string, base64Data: string) => {
  if (!mime.startsWith('image/')) return undefined
  const data = decodeImage(mime, base64Data)
  if (data === undefined) return `[image ${mime}, undecodable]`
  const note = `[image ${mime}, ${data.length} bytes]`
  if (['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(mime)) {
    images.push({ mime, data })
  }
  return note
}

const resourceOut = (contents: ResourceContents, images: Array<McpImage>, text: Array<string>) => {
  if (Predicate.hasProperty('text')(contents) && typeof contents.text === 'string') {
    text.push(contents.text)
    return
  }
  if (Predicate.hasProperty('blob')(contents) && typeof contents.blob === 'string') {
    const blob = contents.blob
    const mime = contents.mimeType ?? 'application/octet-stream'
    text.push(
      pushImage(images, mime, blob) ??
        `[binary resource ${contents.uri} ${mime}, ${Math.floor((blob.length * 3) / 4)} bytes]`,
    )
    return
  }
  text.push('[unsupported resource content]')
}

const blocksOutcome = (blocks: ReadonlyArray<ContentBlock>) => {
  const text: Array<string> = []
  const images: Array<McpImage> = []
  for (const block of blocks) {
    switch (block.type) {
      case 'text':
        text.push(block.text)
        break
      case 'image':
        text.push(pushImage(images, block.mimeType, block.data) ?? `[image ${block.mimeType}]`)
        break
      case 'audio':
        text.push(`[audio ${block.mimeType}]`)
        break
      case 'resource_link':
        text.push(
          `[resource ${block.name}: ${block.uri}${block.description === undefined ? '' : ` — ${block.description}`}]`,
        )
        break
      case 'resource':
        if ('text' in block.resource) {
          text.push(`--- ${block.resource.uri} ---\n${block.resource.text}`)
        } else if ('blob' in block.resource) {
          const mime = block.resource.mimeType ?? 'application/octet-stream'
          text.push(
            pushImage(images, mime, block.resource.blob) ??
              `[binary resource ${block.resource.uri} ${mime}, ${Math.floor((block.resource.blob.length * 3) / 4)} bytes]`,
          )
        } else {
          text.push('[unsupported resource content]')
        }
        break
      default:
        text.push('[unsupported content]')
    }
  }
  return { content: text.join('\n'), images }
}

const outcomeOf = (result: CallToolResult) => {
  const outcome = blocksOutcome(result.content)
  const hasText = result.content.some(block => block.type === 'text')
  if (!hasText && result.structuredContent !== undefined) {
    const json = JSON.stringify(result.structuredContent)
    const repeatsImage = result.content.some(
      block => block.type === 'image' && json.includes(block.data),
    )
    if (!repeatsImage) {
      return {
        content: outcome.content === '' ? json : `${outcome.content}\n${json}`,
        images: outcome.images,
      }
    }
  }
  return outcome
}

const formatSearchPage = (
  entries: ReadonlyArray<readonly [string, string, string, string]>,
  notes: ReadonlyArray<string>,
  offset: number,
  pageSize: number,
  maxBytes: number,
) => {
  const total = entries.length
  const maxFooterLength = Math.max(
    `showing ${total}..=${total} of ${total} matching tools (${total} more; call mcp_search with offset=${total} for the next page)`
      .length,
    `no more matching tools (offset=${offset}, total=${total})`.length,
  )
  const notesCap = Math.min(Math.floor(maxBytes / 4), 2048)
  const noteLines: Array<string> = []
  let notesBytes = 0
  for (const note of notes) {
    const clipped = clipUtf8(note, 256)
    const sep = noteLines.length === 0 ? 0 : 1
    if (notesBytes + sep + byteLength(clipped) > notesCap) {
      const omitted = notes.length - noteLines.length
      const suffix = `(${omitted} more server error(s) omitted)`
      const suffixSep = noteLines.length === 0 ? 0 : 1
      if (notesBytes + suffixSep + suffix.length <= notesCap) {
        notesBytes += suffixSep + suffix.length
        noteLines.push(suffix)
      }
      break
    }
    notesBytes += sep + byteLength(clipped)
    noteLines.push(clipped)
  }

  const footerReserve = total > 0 ? maxFooterLength + 1 : 0
  const notesReserve = noteLines.length === 0 ? 0 : notesBytes + 1
  const entryBudget = Math.max(0, maxBytes - footerReserve - notesReserve)
  const lines: Array<string> = []
  let usedBytes = 0
  let shown = 0
  for (const [server, tool, description, schema] of entries.slice(offset, offset + pageSize)) {
    const shortDescription = [...description].slice(0, 200).join('')
    const full = `server=${server} tool=${tool} — ${shortDescription}\n  schema: ${schema}`
    let line = full
    if (byteLength(full) > entryBudget) {
      const fallback = `server=${server} tool=${tool} — ${shortDescription}\n  schema: (omitted: ${byteLength(schema)} bytes exceeds ${entryBudget}-byte search budget)`
      line = byteLength(fallback) > entryBudget ? clipUtf8(fallback, entryBudget) : fallback
    }
    const sep = lines.length === 0 ? 0 : 1
    if (lines.length > 0 && usedBytes + sep + byteLength(line) > entryBudget) break
    if (lines.length === 0 && byteLength(line) > entryBudget) break
    usedBytes += sep + byteLength(line)
    lines.push(line)
    shown += 1
  }

  if (total > 0 && shown === 0) {
    lines.push(`no more matching tools (offset=${offset}, total=${total})`)
  } else if (offset + shown < total) {
    const nextOffset = offset + shown
    const remaining = total - nextOffset
    lines.push(
      `showing ${offset + 1}..=${nextOffset} of ${total} matching tools (${remaining} more; call mcp_search with offset=${nextOffset} for the next page)`,
    )
  }
  lines.push(...noteLines)
  if (lines.length === 0) lines.push('no matching tools')
  const output = lines.join('\n')
  return byteLength(output) > maxBytes ? clipUtf8(output, maxBytes) : output
}

interface MutableSearchArguments {
  server?: string
  query?: string
  offset: number
}

const parseSearchArguments = (value: unknown) => {
  if (!Predicate.isObject(value)) {
    throw fail('invalid mcp_search arguments: expected a JSON object')
  }
  if (value.server === null) throw fail("'server' must be a non-empty string")
  if (value.server !== undefined && typeof value.server !== 'string') {
    throw fail('invalid mcp_search arguments: server must be a string')
  }
  if (value.server === '') throw fail("'server' must not be empty")
  if (value.query !== undefined && typeof value.query !== 'string') {
    throw fail('invalid mcp_search arguments: query must be a string')
  }
  const offset = value.offset ?? 0
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
    throw fail('invalid mcp_search arguments: offset must be a non-negative integer')
  }
  const parsed: MutableSearchArguments = { offset }
  if (typeof value.server === 'string') parsed.server = value.server
  if (typeof value.query === 'string') parsed.query = value.query
  return parsed
}

const toolError = (error: { readonly message: string }) => fail(error.message)

const poolCall = <A>(effect: Effect.Effect<A, { readonly message: string }>) =>
  effect.pipe(Effect.mapError(toolError))

const checkAllowed = (disabled: ReadonlySet<string>, server: string) => {
  if (disabled.has(server)) throw fail(`MCP server ${server} is disabled for this bot`)
}

export interface McpToolsService {
  readonly specs: Effect.Effect<ReadonlyArray<McpToolSpec>>
  readonly describe: Effect.Effect<
    ReadonlyArray<{ readonly id: string; readonly description: string }>
  >
  readonly execute: (
    name: string,
    argumentsJson: string,
  ) => Effect.Effect<McpToolOutcome | undefined, McpToolError>
}

const jsonArguments = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))

const isMcpTool = (name: string) =>
  ['mcp_search', 'mcp_execute', 'mcp_resources', 'mcp_read', 'mcp_prompts', 'mcp_prompt'].includes(
    name,
  )

export const mcpToolsFor = Effect.fn('McpTools.for')(function* (
  disabled: ReadonlySet<string> = new Set(),
) {
  const pool = yield* McpPool
  const enabledIds = Effect.map(pool.enabledIds, ids => ids.filter(id => !disabled.has(id)))

  const search = Effect.fn('McpTools.search')(function* (value: unknown) {
    const args = yield* Effect.try({
      try: () => parseSearchArguments(value),
      catch: asToolError,
    })
    const terms = words(args.query ?? '')
    const serverFilter = args.server
    const ids = serverFilter === undefined ? yield* enabledIds : [serverFilter]
    if (serverFilter !== undefined)
      yield* Effect.try({
        try: () => checkAllowed(disabled, serverFilter),
        catch: asToolError,
      })
    const scored: Array<{
      readonly score: number
      readonly server: string
      readonly tool: Tool
    }> = []
    const notes: Array<string> = []
    for (const id of ids) {
      const result = yield* Effect.result(poolCall(pool.listTools(id)))
      if (Result.isFailure(result)) {
        notes.push(`${id}: ${result.failure.message}`)
        continue
      }
      for (const tool of result.success) {
        const text = `${id} ${tool.name} ${tool.description ?? ''}`.toLowerCase()
        const score = terms.filter(term => text.includes(term)).length
        if (score > 0 || terms.length === 0) scored.push({ score, server: id, tool })
      }
    }
    scored.sort(
      (a, b) =>
        b.score - a.score ||
        a.server.localeCompare(b.server) ||
        a.tool.name.localeCompare(b.tool.name),
    )
    const entries = scored.map(({ server, tool }) => {
      const description = tool.description ?? tool.title ?? '(no description)'
      return [server, tool.name, description, JSON.stringify(tool.inputSchema)] as const
    })
    return {
      content: formatSearchPage(
        entries,
        notes,
        args.offset,
        SEARCH_PAGE_SIZE,
        SEARCH_PAGE_MAX_BYTES,
      ),
      images: [],
    } satisfies McpToolOutcome
  })

  const call = Effect.fn('McpTools.call')(function* (value: unknown) {
    if (!Predicate.isObject(value)) return yield* fail('arguments must be a JSON object')
    const server = yield* Effect.try({
      try: () => required(value, 'server'),
      catch: asToolError,
    })
    yield* Effect.try({ try: () => checkAllowed(disabled, server), catch: asToolError })
    const tool = yield* Effect.try({
      try: () => required(value, 'tool'),
      catch: asToolError,
    })
    const input = value.arguments
    let argumentsObject: Readonly<Record<string, unknown>> = {}
    if (input !== undefined && input !== null) {
      if (!Predicate.isObject(input)) return yield* fail("'arguments' must be a JSON object")
      argumentsObject = input
    }
    const result = yield* poolCall(pool.callTool(server, tool, argumentsObject))
    const outcome = outcomeOf(result)
    if (result.isError === true) return yield* fail(outcome.content)
    return outcome
  })

  const resources = Effect.fn('McpTools.resources')(function* (value: unknown) {
    if (!Predicate.isObject(value)) return yield* fail('arguments must be a JSON object')
    const filter = stringArg(value, 'server')
    const query = words(stringArg(value, 'query') ?? '')
    const ids = filter === undefined ? yield* enabledIds : [filter]
    if (filter !== undefined)
      yield* Effect.try({
        try: () => checkAllowed(disabled, filter),
        catch: asToolError,
      })
    const lines: Array<string> = []
    for (const id of ids) {
      const resourcesResult = yield* Effect.result(poolCall(pool.listResources(id)))
      if (Result.isFailure(resourcesResult))
        lines.push(`${id}: resources: ${resourcesResult.failure.message}`)
      else {
        for (const resource of resourcesResult.success) {
          const line = `${id}: ${resource.uri} — ${resource.name} ${resource.description ?? ''}`
          if (query.every(term => line.toLowerCase().includes(term))) lines.push(line)
        }
      }
      const templatesResult = yield* Effect.result(poolCall(pool.listResourceTemplates(id)))
      if (Result.isFailure(templatesResult))
        lines.push(`${id}: templates: ${templatesResult.failure.message}`)
      else {
        for (const template of templatesResult.success) {
          const line = `${id}: template ${template.uriTemplate} — ${template.name} ${template.description ?? ''}`
          if (query.every(term => line.toLowerCase().includes(term))) lines.push(line)
        }
      }
    }
    if (lines.length === 0) lines.push('no resources')
    return { content: lines.join('\n'), images: [] } satisfies McpToolOutcome
  })

  const read = Effect.fn('McpTools.read')(function* (value: unknown) {
    if (!Predicate.isObject(value)) return yield* fail('arguments must be a JSON object')
    const server = yield* Effect.try({
      try: () => required(value, 'server'),
      catch: asToolError,
    })
    const uri = yield* Effect.try({
      try: () => required(value, 'uri'),
      catch: asToolError,
    })
    yield* Effect.try({ try: () => checkAllowed(disabled, server), catch: asToolError })
    const result = yield* poolCall(pool.readResource(server, uri))
    const text: Array<string> = []
    const images: Array<McpImage> = []
    for (const contents of result.contents) resourceOut(contents, images, text)
    return { content: text.join('\n'), images } satisfies McpToolOutcome
  })

  const prompts = Effect.fn('McpTools.prompts')(function* (value: unknown) {
    if (!Predicate.isObject(value)) return yield* fail('arguments must be a JSON object')
    const filter = stringArg(value, 'server')
    const query = words(stringArg(value, 'query') ?? '')
    const ids = filter === undefined ? yield* enabledIds : [filter]
    if (filter !== undefined)
      yield* Effect.try({
        try: () => checkAllowed(disabled, filter),
        catch: asToolError,
      })
    const lines: Array<string> = []
    for (const id of ids) {
      const result = yield* Effect.result(poolCall(pool.listPrompts(id)))
      if (Result.isFailure(result)) {
        lines.push(`${id}: ${result.failure.message}`)
        continue
      }
      for (const prompt of result.success) {
        const args = (prompt.arguments ?? [])
          .map(
            argument =>
              `${argument.name}${argument.required === true ? '*' : ''}${argument.description === undefined ? '' : ` — ${argument.description}`}`,
          )
          .join(', ')
        const line = `${id}: ${prompt.name} — ${prompt.description ?? ''}${args === '' ? '' : ` (args: ${args})`}`
        if (query.every(term => line.toLowerCase().includes(term))) lines.push(line)
      }
    }
    if (lines.length === 0) lines.push('no prompts')
    return { content: lines.join('\n'), images: [] } satisfies McpToolOutcome
  })

  const prompt = Effect.fn('McpTools.prompt')(function* (value: unknown) {
    if (!Predicate.isObject(value)) return yield* fail('arguments must be a JSON object')
    const server = yield* Effect.try({
      try: () => required(value, 'server'),
      catch: asToolError,
    })
    const name = yield* Effect.try({
      try: () => required(value, 'name'),
      catch: asToolError,
    })
    yield* Effect.try({ try: () => checkAllowed(disabled, server), catch: asToolError })
    const rawArguments = value.arguments
    const result = yield* poolCall(
      pool.getPrompt(server, name, Predicate.isObject(rawArguments) ? rawArguments : undefined),
    )
    const text: Array<string> = []
    const images: Array<McpImage> = []
    for (const message of result.messages) {
      const outcome = blocksOutcome([message.content])
      images.push(...outcome.images)
      text.push(`${message.role}: ${outcome.content}`)
    }
    return { content: text.join('\n'), images } satisfies McpToolOutcome
  })

  const execute = Effect.fn('McpTools.execute')(function* (name: string, argumentsJson: string) {
    if (!isMcpTool(name)) return undefined
    const parsed = yield* jsonArguments(argumentsJson).pipe(
      Effect.mapError(error => fail(`arguments must be JSON: ${error.message}`)),
    )
    switch (name) {
      case 'mcp_search':
        return yield* search(parsed)
      case 'mcp_execute':
        return yield* call(parsed)
      case 'mcp_resources':
        return yield* resources(parsed)
      case 'mcp_read':
        return yield* read(parsed)
      case 'mcp_prompts':
        return yield* prompts(parsed)
      default:
        return yield* prompt(parsed)
    }
  })

  return {
    specs: Effect.map(pool.anyEnabled, anyEnabled => (anyEnabled ? builtins : [])),
    describe: pool.describe(server => !disabled.has(server)),
    execute,
  } satisfies McpToolsService
})

export class McpTools extends Context.Service<McpTools, McpToolsService>()(
  '@blob-1/core/mcp/tools/McpTools',
) {
  static readonly layer = Layer.effect(McpTools, mcpToolsFor())
}
