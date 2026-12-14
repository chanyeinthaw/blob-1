import { Effect } from 'effect'
import { Prompt } from 'effect/ai'
import { SessionStore } from '@blob-1/storage/sessions'
import { sessionView, type Entry, type Image } from '@blob-1/memory/checkpoint'
import { parse } from '@blob-1/shared/encoding'
import { redact } from '@blob-1/memory/tree'
export const history = Effect.fn('History.read')(function* (name: string) {
  return sessionView(yield* (yield* SessionStore).history(name))
})
export const appendEntry = Effect.fn('History.append')(function* (
  name: string,
  m: Omit<Entry, 'position'>,
) {
  yield* (yield* SessionStore).appendEntry(name, { ...m, content: redact(m.content) })
})
const fileList = (tag: string, files: readonly string[] = []) =>
  files.length ? `\n\n<${tag}>\n${files.join('\n')}\n</${tag}>` : ''
const summary = (m: Entry) =>
  `The conversation history before this point was compacted into the following summary:\n\n<summary>\n${m.content}${fileList('read-files', m.details?.read_files)}${fileList('modified-files', m.details?.modified_files)}\n</summary>`
export const toolResult = (id: string, name: string, result: string) =>
  Prompt.toolMessage({
    content: [
      Prompt.toolResultPart({ id, name, result, providerExecuted: false, isFailure: false }),
    ],
  })
export function toolReplies(images: boolean) {
  const parts: Array<ReturnType<typeof Prompt.filePart> | ReturnType<typeof Prompt.textPart>> = []
  function result(id: string, name: string, content: string, files?: readonly Image[]) {
    if (!files?.length) return toolResult(id, name, content)
    if (!images)
      return toolResult(
        id,
        name,
        content +
          '\n[image omitted: this model does not accept images; use a model with image input]',
      )
    parts.push(
      Prompt.textPart({ text: 'Images from ' + name + ' (' + id + '):' }),
      ...files.map(i => Prompt.filePart({ mediaType: i.mime, data: i.data })),
    )
    return toolResult(id, name, content)
  }
  function flush() {
    return parts.length ? [Prompt.userMessage({ content: parts.splice(0) })] : []
  }
  return { result, flush }
}
const userText = (entry: Entry) => (entry.role === 'summary' ? summary(entry) : entry.content)
export const toPrompt = Effect.fn('toPrompt')(function* (
  system: string,
  entries: readonly Entry[],
  images: boolean,
) {
  const messages: Prompt.Message[] = [Prompt.systemMessage({ content: system })]
  const replies = toolReplies(images)
  for (const m of entries) {
    if (m.role !== 'tool_result') messages.push(...replies.flush())
    const id = m.tool_call_id ?? '',
      name = m.tool_name ?? ''
    if (m.role === 'tool_call') {
      const part = Prompt.toolCallPart({
        id,
        name,
        params: yield* parse(m.content),
        providerExecuted: false,
      })
      const prev = messages.at(-1)
      if (prev?.role === 'assistant')
        messages.splice(-1, 1, Prompt.assistantMessage({ content: [...prev.content, part] }))
      else messages.push(Prompt.assistantMessage({ content: [part] }))
    } else if (m.role === 'tool_result')
      messages.push(replies.result(id, name, m.content, m.images))
    else if (m.role === 'assistant')
      messages.push(Prompt.assistantMessage({ content: [Prompt.textPart({ text: m.content })] }))
    else
      messages.push(
        Prompt.userMessage({
          content: [Prompt.textPart({ text: userText(m) })],
        }),
      )
  }
  return Prompt.fromMessages([...messages, ...replies.flush()])
})

export const taskTranscript = Effect.fn('taskTranscript')(function* (name: string, at: number) {
  const rows = yield* (yield* SessionStore).transcript(name)
  const lines = rows.map(m => {
    if (m.role === 'tool_call') return 'tool: ' + m.tool_name + ' ' + m.content
    if (m.role === 'tool_result') return 'echo: ' + m.content
    return m.role + ': ' + m.content
  })
  const chars = Array.from(lines.join('\n\n'))
  return (
    chars.slice(at, at + 30000).join('') +
    (chars.length > at + 30000 ? '\n[more from at=' + (at + 30000) + ']' : '')
  )
})
