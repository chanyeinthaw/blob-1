/* oxlint-disable eslint/complexity -- Session compaction is intentionally ported branch-for-branch; splitting it would obscure parity with Rust. */
import { Effect, Result, Schema } from 'effect'

import type { LlmClient, Message } from '../models/index.ts'
import { TaskCompactionError } from './errors.ts'
import type { TaskSessionUsage } from './types.ts'

const SUMMARY_SYSTEM =
  'You are a context summarization assistant. Your task is to read a conversation between a user and an AI assistant, then produce a structured summary following the exact format specified.\n\nDo NOT continue the conversation. Do NOT respond to any questions in the conversation. ONLY output the structured summary.'
const INITIAL = `The messages above are a conversation to summarize. Create a structured context checkpoint summary that another LLM will use to continue the work.

Use this EXACT format:

## Goal
[What is the user trying to accomplish? Can be multiple items if the session covers different tasks.]

## Constraints & Preferences
- [Any constraints, preferences, or requirements mentioned by user]
- [Or "(none)" if none were mentioned]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Current work]

### Blocked
- [Issues preventing progress, if any]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [Ordered list of what should happen next]

## Critical Context
- [Any data, examples, or references needed to continue]
- [Or "(none)" if not applicable]

Keep each section concise. Preserve exact file paths, function names, and error messages.`
const UPDATE = `The messages above are NEW conversation messages to incorporate into the existing summary provided in <previous-summary> tags.

Update the existing structured summary with new information. RULES:
- PRESERVE all existing information from the previous summary
- ADD new progress, decisions, and context from the new messages
- UPDATE the Progress section: move items from "In Progress" to "Done" when completed
- UPDATE "Next Steps" based on what was accomplished
- PRESERVE exact file paths, function names, and error messages
- If something is no longer relevant, you may remove it

Use this EXACT format:

## Goal
[Preserve existing goals, add new ones if the task expanded]

## Constraints & Preferences
- [Preserve existing, add new ones discovered]

## Progress
### Done
- [x] [Include previously done items AND newly completed items]

### In Progress
- [ ] [Current work - update based on progress]

### Blocked
- [Current blockers - remove if resolved]

## Key Decisions
- **[Decision]**: [Brief rationale] (preserve all previous, add new)

## Next Steps
1. [Update based on current state]

## Critical Context
- [Preserve important context, add new if needed]

Keep each section concise. Preserve exact file paths, function names, and error messages.`
const TURN_PREFIX = `The messages above are earlier context from an ongoing conversation. Later messages are stored separately and do not need to be reconstructed.

Create a concise checkpoint of the user's request and the progress shown above. This checkpoint will be placed before the later messages so the conversation can continue with the necessary context.

## Original Request
[What did the user ask for?]

## Progress So Far
- [Key decisions and work completed in these messages]

## Context Needed to Continue
- [Information from these messages needed to understand the later work]

Only summarize information explicitly present above. Do not infer or recreate later messages.`

const estimateText = (text: string) => Math.ceil(text.length / 4)

const estimateMessage = (message: Message) => {
  switch (message.type) {
    case 'user':
    case 'assistant':
    case 'summary':
      return estimateText(message.text)
    case 'tool-call':
      return Math.ceil((message.name.length + message.arguments.length) / 4)
    case 'tool-result':
      return estimateText(message.content)
  }
}
export const contextTokens = (
  system: string,
  messages: ReadonlyArray<Message>,
  usage: TaskSessionUsage | undefined,
) => {
  if (usage !== undefined) {
    return (
      usage.tokens +
      messages
        .slice(usage.viewBoundary)
        .reduce((total, message) => total + estimateMessage(message), 0)
    )
  }
  return (
    estimateText(system) + messages.reduce((total, message) => total + estimateMessage(message), 0)
  )
}

const saturatingSub = (left: number, right: number) => Math.max(0, left - right)

const fitPrompt = (
  messages: ReadonlyArray<Message>,
  parts: ReadonlyArray<string | undefined>,
  prefix: string,
  suffix: string,
  window: number | undefined,
  reserve: number,
  start: { value: number },
) => {
  const budget = window === undefined ? undefined : saturatingSub(window, reserve)
  const fixed = `${prefix}${suffix}`
  const fits = (length: number) =>
    budget === undefined || estimateText(SUMMARY_SYSTEM) + Math.ceil(length / 4) <= budget
  const fixedLength = fixed.length
  if (!fits(fixedLength)) {
    return new TaskCompactionError({
      message:
        'Summarization instructions and previous summary exceed the summarizer context window',
    })
  }
  const marker = '[Earlier messages omitted]\n\n'
  let length = 0
  let nextCall = false
  let selected = messages.length
  for (let i = messages.length - 1; i >= start.value; i -= 1) {
    const message = messages[i]!
    const isCall = message.type === 'tool-call'
    const part = parts[i]
    if (part !== undefined) {
      length += part.length
      if (isCall && nextCall) {
        length += 2
      } else {
        if (length > part.length) length += 2
        if (isCall) length += '[Assistant tool calls]: '.length
      }
    }
    nextCall = isCall
    const markerLength = i > 0 ? marker.length : 0
    if (fits(fixedLength + markerLength + length)) selected = i
  }
  start.value = selected
  if (selected === messages.length) {
    if (selected > 0 && fits(fixedLength + marker.length)) {
      return Effect.succeed(`${prefix}${marker}${suffix}`)
    }
    return Effect.succeed(fixed)
  }
  let rendered = ''
  let inCalls = false
  for (let i = selected; i < messages.length; i += 1) {
    const isCall = messages[i]!.type === 'tool-call'
    const part = parts[i]
    if (part !== undefined) {
      if (isCall && inCalls) {
        rendered += '; '
      } else {
        if (rendered !== '') rendered += '\n\n'
        if (isCall) rendered += '[Assistant tool calls]: '
      }
      rendered += part
    }
    inCalls = isCall
  }
  return Effect.succeed(`${prefix}${selected > 0 ? marker : ''}${rendered}${suffix}`)
}

const promptPart = (message: Message) => {
  switch (message.type) {
    case 'user':
      return message.text === '' ? undefined : `[User]: ${message.text}`
    case 'assistant':
      return `[Assistant]: ${message.text}`
    case 'summary':
      return `[Summary]: ${message.text}`
    case 'tool-call':
      return `${message.name}(${message.arguments})`
    case 'tool-result': {
      const chars = Array.from(message.content)
      const prefix = chars.slice(0, 2000).join('')
      const suffix =
        chars.length > 2000 ? `\n\n[... ${chars.length - 2000} more characters truncated]` : ''
      return `[Tool result]: ${prefix}${suffix}`
    }
  }
}

const summarize = Effect.fnUntraced(function* (
  llm: LlmClient,
  messages: ReadonlyArray<Message>,
  prefix: string,
  suffix: string,
  window: number | undefined,
  reserve: number,
  onModel: () => void,
) {
  const parts = messages.map(promptPart)
  const start = { value: 0 }
  let response
  for (;;) {
    const prompt = yield* fitPrompt(messages, parts, prefix, suffix, window, reserve, start)
    onModel()
    const completed = yield* llm
      .complete({
        system: SUMMARY_SYSTEM,
        messages: [{ type: 'user', text: prompt }],
        tools: [],
        kind: 'compaction',
      })
      .pipe(Effect.result)
    if (Result.isFailure(completed)) {
      if (completed.failure._tag !== 'ModelContextOverflowError') {
        return yield* completed.failure
      }
      const remaining = messages.length - start.value
      if (remaining <= 1) return yield* completed.failure
      start.value += Math.ceil(remaining / 2)
      continue
    }
    response = completed.success
    break
  }
  if (response.toolCalls.length > 0) {
    return yield* new TaskCompactionError({ message: 'Summarization attempted to call a tool' })
  }
  if (response.text.trim() === '') {
    return yield* new TaskCompactionError({ message: 'Summarization returned empty text' })
  }
  return response.text
})

const nonNegativeInt = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)))
const readArguments = Schema.Struct({
  path: Schema.String,
  offset: Schema.optionalKey(nonNegativeInt),
  limit: Schema.optionalKey(nonNegativeInt),
})
const writeArguments = Schema.Struct({
  path: Schema.String,
  content: Schema.String,
})
const editArguments = Schema.Struct({
  path: Schema.String,
  edits: Schema.Array(
    Schema.Struct({
      oldText: Schema.String,
      newText: Schema.String,
    }),
  ),
})

const decodeReadArguments = Schema.decodeUnknownEffect(Schema.fromJsonString(readArguments), {
  onExcessProperty: 'error',
})
const decodeWriteArguments = Schema.decodeUnknownEffect(Schema.fromJsonString(writeArguments), {
  onExcessProperty: 'error',
})
const decodeEditArguments = Schema.decodeUnknownEffect(Schema.fromJsonString(editArguments), {
  onExcessProperty: 'error',
})

const fileAction = Effect.fnUntraced(function* (name: string, argumentsJson: string) {
  if (name === 'read') {
    const decoded = yield* decodeReadArguments(argumentsJson).pipe(Effect.result)
    if (Result.isFailure(decoded)) return undefined
    return { kind: 'read', path: decoded.success.path }
  }
  if (name === 'write') {
    const decoded = yield* decodeWriteArguments(argumentsJson).pipe(Effect.result)
    if (Result.isFailure(decoded)) return undefined
    return { kind: 'modified', path: decoded.success.path }
  }
  if (name === 'edit') {
    const decoded = yield* decodeEditArguments(argumentsJson).pipe(Effect.result)
    if (Result.isFailure(decoded)) return undefined
    return { kind: 'modified', path: decoded.success.path }
  }
  return undefined
})

const utf8Encoder = new TextEncoder()
const compareUtf8 = (left: string, right: string) => {
  const a = utf8Encoder.encode(left)
  const b = utf8Encoder.encode(right)
  const length = Math.min(a.length, b.length)
  for (let i = 0; i < length; i += 1) {
    const difference = a[i]! - b[i]!
    if (difference !== 0) return difference
  }
  return a.length - b.length
}

const sorted = (values: ReadonlySet<string>) => [...values].toSorted(compareUtf8)
export const compactMessages = Effect.fnUntraced(function* (
  llm: LlmClient,
  messages: ReadonlyArray<Message>,
  keep: number,
  window: number | undefined,
  reserve: number,
  onModel: () => void,
) {
  const first = messages[0]
  const previous = first?.type === 'summary' ? first : undefined
  const boundary = previous === undefined ? 0 : 1
  const valid: Array<number> = []
  for (let i = boundary; i < messages.length; i += 1) {
    const message = messages[i]!
    if (message.type === 'user' || message.type === 'assistant') {
      valid.push(i)
    } else if (message.type === 'tool-call' && (i === 0 || messages[i - 1]!.type !== 'tool-call')) {
      valid.push(i)
    }
  }
  const firstValid = valid[0]
  if (firstValid === undefined) return undefined

  let accumulated = 0
  let cut = firstValid
  for (let i = messages.length - 1; i >= boundary; i -= 1) {
    const tokens = estimateMessage(messages[i]!)
    if (tokens === 0) continue
    accumulated += tokens
    if (accumulated >= keep) {
      cut = valid.find(index => index >= i) ?? valid[valid.length - 1]!
      break
    }
  }

  let turnStart: number | undefined
  if (messages[cut]!.type !== 'user') {
    for (let i = cut - 1; i >= boundary; i -= 1) {
      if (messages[i]!.type === 'user') {
        turnStart = i
        break
      }
    }
  }
  const historyEnd = turnStart ?? cut
  const history = messages.slice(boundary, historyEnd)
  const prefix = messages.slice(historyEnd, cut)
  if (history.length === 0 && prefix.length === 0) return undefined

  const read = new Set<string>(previous?.readFiles ?? [])
  const modified = new Set<string>(previous?.modifiedFiles ?? [])
  for (const message of messages.slice(boundary, cut)) {
    if (message.type !== 'tool-call') continue
    const action = yield* fileAction(message.name, message.arguments)
    if (action === undefined) continue
    if (action.kind === 'read') {
      read.add(action.path)
    } else {
      modified.add(action.path)
    }
  }
  for (const path of modified) read.delete(path)

  let text: string
  if (history.length === 0) {
    text = previous?.text ?? 'No prior history.'
  } else {
    const previousBlock =
      previous === undefined ? '' : `<previous-summary>\n${previous.text}\n</previous-summary>\n\n`
    const suffix = `\n</conversation>\n\n${previousBlock}${previous === undefined ? INITIAL : UPDATE}`
    text = yield* summarize(llm, history, '<conversation>\n', suffix, window, reserve, onModel)
  }
  if (prefix.length > 0) {
    const prefixSummary = yield* summarize(
      llm,
      prefix,
      '# Conversation\n',
      `\n\n# Instructions\n${TURN_PREFIX}`,
      window,
      reserve,
      onModel,
    )
    text += `\n\n---\n\n**Turn Context (split turn):**\n\n${prefixSummary}`
  }

  return {
    summary: {
      type: 'summary' as const,
      text,
      firstKept: 0,
      readFiles: sorted(read),
      modifiedFiles: sorted(modified),
    },
    cut,
  }
})
