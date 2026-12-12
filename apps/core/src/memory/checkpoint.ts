import type { Slot } from '@blob-1/contracts'
import { Effect, Option, Result, Schema } from 'effect'
import { Prompt } from 'effect/ai'
import { problem } from '../shared/services.ts'
import { generate } from '../models/language.ts'
import { INITIAL, SYSTEM, TURN_PREFIX, UPDATE } from './prompts.ts'
import { overflow } from './summarize.ts'

export const Details = Schema.Struct({
  first_kept: Schema.Int,
  read_files: Schema.Array(Schema.String),
  modified_files: Schema.Array(Schema.String),
})
export interface Image {
  mime: string
  data: Uint8Array
}
export interface Entry {
  images?: readonly Image[]
  role: 'user' | 'assistant' | 'summary' | 'tool_call' | 'tool_result'
  content: string
  tool_name?: string | null
  tool_call_id?: string | null
  details?: typeof Details.Type | null
  position: number
}
export const reserve = 16384
const estimate = (s: string) => Math.ceil(s.length / 4)
const cost = (m: Entry) =>
  Math.ceil((m.content.length + (m.role === 'tool_call' ? (m.tool_name?.length ?? 0) : 0)) / 4)
export const tokens = (
  messages: readonly Entry[],
  system = '',
  usage?: { tokens: number; boundary: number },
) =>
  messages
    .slice(usage?.boundary ?? 0)
    .reduce((n, m) => n + cost(m), usage?.tokens ?? estimate(system))
export function sessionView(rows: readonly Entry[]) {
  const prev = rows.findLast(m => m.role === 'summary')
  if (!prev?.details) return rows
  return [prev, ...rows.slice(prev.details.first_kept).filter(m => m.role !== 'summary')]
}
function part(m: Entry) {
  const s = m.content
  switch (m.role) {
    case 'user':
      return s ? '[User]: ' + s : null
    case 'assistant':
      return '[Assistant]: ' + s
    case 'summary':
      return '[Summary]: ' + s
    case 'tool_call':
      return m.tool_name + '(' + s + ')'
    case 'tool_result': {
      const chars = Array.from(s)
      return (
        '[Tool result]: ' +
        chars.slice(0, 2000).join('') +
        (chars.length > 2000
          ? '\n\n[... ' + (chars.length - 2000) + ' more characters truncated]'
          : '')
      )
    }
  }
}
const marker = '[Earlier messages omitted]\n\n'
const calls = '[Assistant tool calls]: '
function renderParts(messages: readonly Entry[], start: number) {
  let text = '',
    inCalls = false
  for (const m of messages.slice(start)) {
    const item = part(m),
      call = m.role === 'tool_call'
    if (item !== null) {
      if (call && inCalls) text += '; '
      else text += (text ? '\n\n' : '') + (call ? calls : '')
      text += item
    }
    inCalls = call
  }
  return text
}
function select(messages: readonly Entry[], start: number, available: number) {
  let length = 0,
    selected = messages.length,
    nextCall = false
  for (let i = messages.length - 1; i >= start; i--) {
    const m = messages[i]
    if (!m) continue
    const call = m.role === 'tool_call'
    const item = part(m)
    if (item !== null) {
      if (length) length += 2
      if (call && !nextCall) length += calls.length
      length += item.length
    }
    nextCall = call
    if (length + (i ? marker.length : 0) <= available) selected = i
  }
  return selected
}
function fitPrompt(
  messages: readonly Entry[],
  prefix: string,
  suffix: string,
  window: number,
  start = 0,
) {
  const available =
    (Math.max(0, window - reserve) - estimate(SYSTEM)) * 4 - prefix.length - suffix.length
  if (available < 0) return null
  const selected = select(messages, start, available)
  const omitted = selected > 0 && marker.length <= available ? marker : ''
  return { selected, prompt: prefix + omitted + renderParts(messages, selected) + suffix }
}
const summarize = Effect.fn('summarize')(function* (
  messages: readonly Entry[],
  prefix: string,
  suffix: string,
  window: number,
  choice: Slot,
) {
  let start = 0
  while (true) {
    const fitted = fitPrompt(messages, prefix, suffix, window, start)
    if (!fitted)
      return yield* problem(
        'Summarization instructions and previous summary exceed the summarizer context window',
      )
    const req = Prompt.make([
      { role: 'system', content: SYSTEM },
      { role: 'user', content: fitted.prompt },
    ])
    const response = yield* Effect.result(generate('compaction', req, [], choice))
    if (Result.isFailure(response)) {
      const remaining = messages.length - fitted.selected
      if (!overflow(response.failure.message) || remaining <= 1) return yield* response.failure
      start = fitted.selected + Math.ceil(remaining / 2)
      continue
    }
    const { output } = response.success
    if (output.toolCalls.length) return yield* problem('Summarization attempted to call a tool')
    if (!output.text.trim()) return yield* problem('Summarization returned empty text')
    return output.text
  }
})
const validCut = (m: Entry, i: number, all: readonly Entry[]) =>
  m.role === 'user' ||
  m.role === 'assistant' ||
  (m.role === 'tool_call' && all[i - 1]?.role !== 'tool_call')
function chooseBoundary(messages: readonly Entry[], keep: number) {
  const valid = messages.flatMap((m, i) => (validCut(m, i, messages) ? [i] : []))
  let cut = valid[0]
  if (cut === undefined) return
  let total = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (!m || m.role === 'summary' || !cost(m)) continue
    total += cost(m)
    if (total >= keep) {
      cut = valid.find(v => v >= i) ?? valid.at(-1) ?? cut
      break
    }
  }
  return cut
}
function cutPoint(messages: readonly Entry[], keep: number) {
  const cut = chooseBoundary(messages, keep)
  if (cut === undefined) return
  const boundary = messages[0]?.role === 'summary' ? 1 : 0
  if (cut === boundary) return
  const user = messages.slice(boundary, cut).findLastIndex(m => m.role === 'user')
  const historyEnd = messages[cut]?.role === 'user' || user < 0 ? cut : user + boundary
  return {
    cut,
    history: messages.slice(boundary, historyEnd),
    prefix: messages.slice(historyEnd, cut),
  }
}
const readPath = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      path: Schema.String,
      offset: Schema.optional(Schema.Int),
      limit: Schema.optional(Schema.Int),
    }),
  ),
  { onExcessProperty: 'error' },
)
const writePath = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ path: Schema.String, content: Schema.String })),
  { onExcessProperty: 'error' },
)
const editPath = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      path: Schema.String,
      edits: Schema.Array(Schema.Struct({ oldText: Schema.String, newText: Schema.String })),
    }),
  ),
  { onExcessProperty: 'error' },
)
const compare = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b))
const filePath = (m: Entry) =>
  m.tool_name === 'read'
    ? readPath(m.content)
    : m.tool_name === 'write'
      ? writePath(m.content)
      : m.tool_name === 'edit'
        ? editPath(m.content)
        : Option.none()
function files(entries: readonly Entry[]) {
  const read = new Set(entries[0]?.details?.read_files)
  const modified = new Set(entries[0]?.details?.modified_files)
  for (const m of entries) {
    if (m.role !== 'tool_call') continue
    const path: Option.Option<{ path: string }> = filePath(m)
    if (Option.isSome(path)) (m.tool_name === 'read' ? read : modified).add(path.value.path)
  }

  return {
    read_files: [...read].filter(f => !modified.has(f)).toSorted(compare),
    modified_files: [...modified].toSorted(compare),
  }
}
const summarizeHistory = Effect.fn('summarizeHistory')(function* (
  first: Entry | undefined,
  history: readonly Entry[],
  window: number,
  choice: Slot,
) {
  const prev = first?.role === 'summary' ? first.content : undefined
  if (!history.length) return prev ?? 'No prior history.'
  const instructions =
    prev === undefined
      ? INITIAL
      : '<previous-summary>\n' + prev + '\n</previous-summary>\n\n' + UPDATE
  return yield* summarize(
    history,
    '<conversation>\n',
    '\n</conversation>\n\n' + instructions,
    window,
    choice,
  )
})
export const checkpoint = Effect.fn('checkpoint')(function* (
  messages: readonly Entry[],
  window: number,
  summaryWindow: number,
  forced: boolean,
  choice: Slot,
) {
  let keep = Math.max(1, Math.min(20000, Math.floor((window - reserve) / 2)))
  if (forced) keep = Math.max(1, Math.min(keep, Math.floor(tokens(messages) / 2)))
  const split = cutPoint(messages, keep)
  if (!split) return
  const { cut, history, prefix } = split
  const kept = messages[cut]
  if (!kept) return
  let content = yield* summarizeHistory(messages[0], history, summaryWindow, choice)
  if (prefix.length)
    content +=
      '\n\n---\n\n**Turn Context (split turn):**\n\n' +
      (yield* summarize(
        prefix,
        '# Conversation\n',
        '\n\n# Instructions\n' + TURN_PREFIX,
        summaryWindow,
        choice,
      ))
  if (forced && estimate(content) + tokens(messages.slice(cut)) >= tokens(messages)) return
  return { content, details: { first_kept: kept.position, ...files(messages.slice(0, cut)) } }
})
