import { Effect, Schema } from 'effect'
import { Prompt } from 'effect/ai'
import { SqlClient } from 'effect/sql'
import { Details, sessionView, type Entry, type Image } from '../memory/checkpoint.ts'
import { json, parse } from '../shared/encoding.ts'
import { problem } from '../shared/services.ts'
import { redact } from '../memory/tree.ts'
const details = Schema.decodeUnknownEffect(Schema.fromJsonString(Details))
export const history = Effect.fn('history')(function* (name: string) {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<
    Omit<Entry, 'details'> & { details: string | null }
  >`select * from messages where session_id=${'task:' + name} order by position`
  if (!rows.length) return yield* problem('Unknown task ' + name)
  const files = yield* sql<
    Image & { position: number }
  >`select position,mime,data from message_images where session_id=${'task:' + name} order by position,idx`
  const entries = yield* Effect.forEach(rows, row =>
    Effect.gen(function* () {
      return {
        ...row,
        images: files.filter(image => image.position === row.position),
        details: row.details ? yield* details(row.details) : null,
      }
    }),
  )
  return sessionView(entries)
})
export const appendEntry = Effect.fn('appendEntry')(function* (
  name: string,
  m: Omit<Entry, 'position'>,
) {
  const sql = yield* SqlClient.SqlClient
  const session = 'task:' + name
  const extra = m.details ? yield* json(m.details) : null
  const [saved] = yield* sql<{
    position: number
  }>`insert into messages(session_id,position,role,content,tool_call_id,tool_name,details) select ${session},coalesce(max(position),-1)+1,${m.role},${redact(m.content)},${m.tool_call_id ?? null},${m.tool_name ?? null},${extra} from messages where session_id=${session} returning position`
  if (!saved) return yield* problem('Failed to save task message')
  for (const [i, image] of (m.images ?? []).entries())
    yield* sql`insert into message_images values(${session},${saved.position},${i},${image.mime},${image.data})`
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
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<
    Pick<Entry, 'role' | 'content' | 'tool_name'>
  >`select role,content,tool_name from messages where session_id=${'task:' + name} order by position`
  if (!rows.length) return yield* problem('Unknown task: ' + name)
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
