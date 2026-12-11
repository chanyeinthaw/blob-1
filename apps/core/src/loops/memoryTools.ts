import { Effect, Schema } from 'effect'

import type { MemoryService } from '../memory/Memory.ts'
import type { TaskSession } from '../tasks/types.ts'
import { ToolError, type Tool } from '../toolkit/Tool.ts'

const ZoomArgs = Schema.Struct({
  id: Schema.Union([Schema.Int, Schema.String]),
  n: Schema.optionalKey(Schema.Int),
  at: Schema.optionalKey(Schema.Int),
})
const IdArgs = Schema.Struct({ id: Schema.Int })

const decodeArgs = <S extends Schema.Constraint>(name: string, schema: S, args: string) =>
  Schema.decodeEffect(Schema.fromJsonString(schema))(args).pipe(
    Effect.mapError(
      error => new ToolError({ message: `Invalid arguments for tool "${name}": ${error.message}` }),
    ),
  )

const output = (content: string) => ({ content })
const toolError = (error: { readonly message: string }) => new ToolError({ message: error.message })
const isInteger = Schema.is(Schema.Int)

export const renderTaskZoom = (session: TaskSession, offset: number) => {
  const body = session.messages
    .map(message => {
      if (message.type === 'summary')
        return `[summary firstKept=${message.firstKept}] ${message.text}`
      if (message.type === 'tool-call')
        return `[tool-call ${message.name} ${message.id}] ${message.arguments}`
      if (message.type === 'tool-result')
        return `[tool-result ${message.name} ${message.id}] ${message.content}`
      return `[${message.type}] ${message.text}`
    })
    .join('\n\n')
  const page = body.slice(offset, offset + 30_000)
  const end = offset + page.length
  return `${page}${end < body.length ? `\n\ncall zoom task ${session.id.slice(5)} offset ${end} for the next page` : ''}`
}

export interface MemoryToolsInput {
  readonly memory: MemoryService
  readonly zoomTask: (
    name: string,
    offset: number,
  ) => Effect.Effect<string, { readonly message: string }>
}

export const memoryTools = ({ memory, zoomTask }: MemoryToolsInput) =>
  [
    {
      spec: {
        name: 'zoom',
        description:
          "Open the line id+n of the view into the two lines of n/2 under it; n = 1 gives the message whole. With a task id, give that task's chat as stored, with older parts summarized if compacted. With an inbox id like i12, give that batch's full messages. A long text comes in pages from character at, saying where to go on.",
        inputSchema:
          '{"type":"object","properties":{"id":{"oneOf":[{"type":"integer"},{"type":"string"}]},"n":{"type":"integer"},"at":{"type":"integer"}},"required":["id"]}',
      },
      scopes: ['chat', 'task'],
      run: Effect.fnUntraced(function* (args) {
        const input = yield* decodeArgs('zoom', ZoomArgs, args)
        if (!isInteger(input.id)) {
          return output(yield* zoomTask(input.id, input.at ?? 0).pipe(Effect.mapError(toolError)))
        }
        return output(
          yield* memory
            .zoomWithTime(input.id, input.n ?? 1, input.at ?? 0, () => undefined)
            .pipe(Effect.mapError(toolError)),
        )
      }),
    },
    {
      spec: {
        name: 'date',
        description: 'The date and time of message id.',
        inputSchema: '{"type":"object","properties":{"id":{"type":"integer"}},"required":["id"]}',
      },
      scopes: ['chat', 'task'],
      run: Effect.fnUntraced(function* (args) {
        const input = yield* decodeArgs('date', IdArgs, args)
        return output(yield* memory.date(input.id).pipe(Effect.mapError(toolError)))
      }),
    },
  ] satisfies ReadonlyArray<Tool>
