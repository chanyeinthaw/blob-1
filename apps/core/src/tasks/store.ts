import { Context, Effect, Layer, Schema } from 'effect'
import { SqlClient } from 'effect/sql'

import type { Image, Message } from '../models/index.ts'
import { redactCallbackTokens, redactJsonValue } from '../memory/redact.ts'
import { storeError, StoreError } from '../store/errors.ts'
import type { TaskChoice, TaskSession } from './types.ts'

interface UsageRow {
  readonly usage_tokens: number | null
  readonly usage_boundary: number | null
}

interface MessageRow {
  readonly role: string
  readonly content: string
  readonly tool_call_id: string | null
  readonly tool_name: string | null
  readonly details: string | null
}

interface ImageRow {
  readonly position: number
  readonly mime: string
  readonly data: Uint8Array
}

interface StoredRow {
  readonly next: number
}

interface ChoiceRow {
  readonly provider: string
  readonly model: string
  readonly reasoning: string
}

const summaryDetails = Schema.Struct({
  first_kept: Schema.Int,
  read_files: Schema.Array(Schema.String),
  modified_files: Schema.Array(Schema.String),
})
const decodeSummaryDetails = Schema.decodeUnknownEffect(Schema.fromJsonString(summaryDetails))
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.MutableJson))

const redactJsonArguments = (raw: string) => {
  try {
    const decoded = decodeJson(raw)
    const original = JSON.stringify(decoded)
    const redacted = redactJsonValue(decoded)
    const redactedText = JSON.stringify(redacted)
    return redactedText === original ? raw : redactedText
  } catch {
    return redactCallbackTokens(raw)
  }
}

const messageParts = (message: Message) => {
  switch (message.type) {
    case 'summary':
      return {
        role: 'summary',
        content: message.text,
        toolCallId: null,
        toolName: null,
        details: JSON.stringify({
          first_kept: message.firstKept,
          read_files: message.readFiles,
          modified_files: message.modifiedFiles,
        }),
      }
    case 'user':
      return {
        role: 'user',
        content: message.text,
        toolCallId: null,
        toolName: null,
        details: null,
      }
    case 'assistant':
      return {
        role: 'assistant',
        content: message.text,
        toolCallId: null,
        toolName: null,
        details: null,
      }
    case 'tool-call':
      return {
        role: 'tool_call',
        content: message.arguments,
        toolCallId: message.id,
        toolName: message.name,
        details: null,
      }
    case 'tool-result':
      return {
        role: 'tool_result',
        content: message.content,
        toolCallId: message.id,
        toolName: message.name,
        details: null,
      }
  }
}

const loadError = (message: string) =>
  new StoreError({ operation: 'TaskSessions.load', message, cause: undefined })

const parseMessage = Effect.fnUntraced(function* (row: MessageRow, images: ReadonlyArray<Image>) {
  switch (row.role) {
    case 'summary': {
      if (row.details === null) return yield* loadError('summary message lacks details')
      const details = yield* decodeSummaryDetails(row.details).pipe(
        Effect.mapError(
          error =>
            new StoreError({
              operation: 'TaskSessions.load',
              message: error.message,
              cause: error,
            }),
        ),
      )
      return {
        type: 'summary' as const,
        text: row.content,
        firstKept: details.first_kept,
        readFiles: details.read_files,
        modifiedFiles: details.modified_files,
      }
    }
    case 'user':
      return { type: 'user' as const, text: row.content }
    case 'assistant':
      return { type: 'assistant' as const, text: row.content }
    case 'tool_call':
      if (row.tool_call_id === null || row.tool_name === null) {
        return yield* loadError('tool call message lacks tool identity')
      }
      return {
        type: 'tool-call' as const,
        id: row.tool_call_id,
        name: row.tool_name,
        arguments: row.content,
      }
    case 'tool_result':
      if (row.tool_call_id === null || row.tool_name === null) {
        return yield* loadError('tool result message lacks tool identity')
      }
      return {
        type: 'tool-result' as const,
        id: row.tool_call_id,
        name: row.tool_name,
        content: row.content,
        images,
      }
    default:
      return yield* loadError(`unknown message role: ${row.role}`)
  }
})

const prefixSuccessor = (prefix: string) => {
  const chars = Array.from(prefix)
  while (chars.length > 0) {
    const char = chars.pop()!
    const code = char.codePointAt(0)!
    if (code < 0x10ffff) {
      chars.push(String.fromCodePoint(code + 1))
      return chars.join('')
    }
  }
  return undefined
}

export interface TaskSessionStoreService {
  readonly createTaskSession: (
    agentId: string,
    name: string,
    text: string,
    choice: TaskChoice,
  ) => Effect.Effect<boolean, StoreError>
  readonly load: (agentId: string, id: string) => Effect.Effect<TaskSession | undefined, StoreError>
  readonly save: (agentId: string, session: TaskSession) => Effect.Effect<void, StoreError>
  readonly sessionIds: (
    agentId: string,
    prefix: string,
  ) => Effect.Effect<ReadonlyArray<string>, StoreError>
  readonly taskChoice: (
    agentId: string,
    name: string,
  ) => Effect.Effect<TaskChoice | undefined, StoreError>
}

export class TaskSessionStore extends Context.Service<TaskSessionStore, TaskSessionStoreService>()(
  '@blob-1/core/tasks/store/TaskSessionStore',
) {
  static readonly layer = Layer.suspend(() =>
    Layer.effect(TaskSessionStore, makeTaskSessionStore()),
  )
}

const makeTaskSessionStore = Effect.fn('TaskSessionStore.make')(function* () {
  const sql = yield* SqlClient.SqlClient

  const createTaskSession = Effect.fn('TaskSessionStore.createTaskSession')(function* (
    agentId: string,
    name: string,
    text: string,
    choice: TaskChoice,
  ) {
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const id = `task:${name}`
          const inserted = yield* sql<{ readonly id: string }>`
            INSERT INTO sessions (agent_id, id)
            VALUES (${agentId}, ${id})
            ON CONFLICT(agent_id, id) DO NOTHING
            RETURNING id
          `
          if (inserted.length === 0) return false
          yield* sql`
            INSERT INTO messages (agent_id, session_id, position, role, content)
            VALUES (${agentId}, ${id}, 0, 'user', ${redactCallbackTokens(text)})
          `
          yield* sql`
            INSERT INTO task_choices (agent_id, id, provider, model, reasoning)
            VALUES (${agentId}, ${name}, ${choice.provider}, ${choice.model}, ${choice.reasoning})
          `
          return true
        }),
      )
      .pipe(Effect.mapError(storeError('TaskSessions.createTaskSession')))
  })

  const load = Effect.fn('TaskSessionStore.load')(function* (agentId: string, id: string) {
    return yield* Effect.gen(function* () {
      const usageRows = yield* sql<UsageRow>`
        SELECT usage_tokens, usage_boundary
        FROM sessions
        WHERE agent_id = ${agentId} AND id = ${id}
      `
      const usageRow = usageRows[0]
      if (usageRow === undefined) return undefined
      const rows = yield* sql<MessageRow>`
        SELECT role, content, tool_call_id, tool_name, details
        FROM messages
        WHERE agent_id = ${agentId} AND session_id = ${id}
        ORDER BY position
      `
      const imageRows = yield* sql<ImageRow>`
        SELECT position, mime, data
        FROM message_images
        WHERE agent_id = ${agentId} AND session_id = ${id}
        ORDER BY position, idx
      `
      const imagesByPosition = new Map<number, Array<Image>>()
      for (const row of imageRows) {
        if (rows[row.position]?.role !== 'tool_result') {
          return yield* loadError('image references a non-tool result')
        }
        const images = imagesByPosition.get(row.position) ?? []
        images.push({ mime: row.mime, data: row.data })
        imagesByPosition.set(row.position, images)
      }
      const messages: Array<Message> = []
      for (const [index, row] of rows.entries()) {
        messages.push(yield* parseMessage(row, imagesByPosition.get(index) ?? []))
      }
      const usage =
        usageRow.usage_tokens === null || usageRow.usage_boundary === null
          ? undefined
          : { tokens: usageRow.usage_tokens, viewBoundary: usageRow.usage_boundary }
      return { id, messages, usage }
    }).pipe(Effect.mapError(storeError('TaskSessions.load')))
  })

  const save = Effect.fn('TaskSessionStore.save')(function* (
    agentId: string,
    session: TaskSession,
  ) {
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO sessions (agent_id, id, usage_tokens, usage_boundary)
            VALUES (
              ${agentId},
              ${session.id},
              ${session.usage?.tokens ?? null},
              ${session.usage?.viewBoundary ?? null}
            )
            ON CONFLICT(agent_id, id) DO UPDATE SET
              usage_tokens = excluded.usage_tokens,
              usage_boundary = excluded.usage_boundary
          `
          const storedRows = yield* sql<StoredRow>`
            SELECT COALESCE(MAX(position) + 1, 0) AS next
            FROM messages
            WHERE agent_id = ${agentId} AND session_id = ${session.id}
          `
          const storedRow = storedRows[0]
          if (storedRow === undefined) {
            return yield* new StoreError({
              operation: 'TaskSessions.save',
              message: 'message count query returned no row',
              cause: undefined,
            })
          }
          const stored = storedRow.next
          if (stored > session.messages.length) {
            return yield* new StoreError({
              operation: 'TaskSessions.save',
              message: 'stored session is longer than the session being saved',
              cause: undefined,
            })
          }
          for (const [index, message] of session.messages.entries()) {
            if (index < stored) continue
            const parts = messageParts(message)
            const content =
              parts.role === 'tool_call'
                ? redactJsonArguments(parts.content)
                : redactCallbackTokens(parts.content)
            yield* sql`
              INSERT INTO messages (
                agent_id,
                session_id,
                position,
                role,
                content,
                tool_call_id,
                tool_name,
                details
              )
              VALUES (
                ${agentId},
                ${session.id},
                ${index},
                ${parts.role},
                ${content},
                ${parts.toolCallId},
                ${parts.toolName},
                ${parts.details}
              )
            `
            if (message.type === 'tool-result') {
              for (const [imageIndex, image] of message.images.entries()) {
                yield* sql`
                  INSERT INTO message_images (agent_id, session_id, position, idx, mime, data)
                  VALUES (
                    ${agentId},
                    ${session.id},
                    ${index},
                    ${imageIndex},
                    ${image.mime},
                    ${image.data}
                  )
                `
              }
            }
          }
        }),
      )
      .pipe(Effect.mapError(storeError('TaskSessions.save')))
  })

  const sessionIds = Effect.fn('TaskSessionStore.sessionIds')(function* (
    agentId: string,
    prefix: string,
  ) {
    const successor = prefixSuccessor(prefix)
    const rows = yield* sql<{ readonly id: string }>`
      SELECT id
      FROM sessions
      WHERE agent_id = ${agentId}
        AND id >= ${prefix}
        AND (${successor ?? null} IS NULL OR id < ${successor ?? null})
      ORDER BY id
    `.pipe(Effect.mapError(storeError('TaskSessions.sessionIds')))
    return rows.map(row => row.id)
  })

  const taskChoice = Effect.fn('TaskSessionStore.taskChoice')(function* (
    agentId: string,
    name: string,
  ) {
    const rows = yield* sql<ChoiceRow>`
      SELECT provider, model, reasoning
      FROM task_choices
      WHERE agent_id = ${agentId} AND id = ${name}
    `.pipe(Effect.mapError(storeError('TaskSessions.taskChoice')))
    return rows[0]
  })

  return TaskSessionStore.of({
    createTaskSession,
    load,
    save,
    sessionIds,
    taskChoice,
  })
})
