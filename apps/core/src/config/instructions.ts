import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'

import { DEFAULT_INSTRUCTIONS } from '../loops/prompt.ts'
import { storeError } from '../store/errors.ts'
import { ToolError, type Tool, type ToolContext } from '../toolkit/Tool.ts'
import { asToolError, decodeToolArguments, requireWebOrigin } from './shared.ts'

const InstructionsInput = Schema.Struct({
  action: Schema.Literals(['show', 'set', 'reset']),
  text: Schema.optionalKey(Schema.String),
})

const readInstructions = (sql: SqlClient.SqlClient, agentId: string) =>
  sql<{ readonly text: string }>`
    SELECT text FROM instructions
    WHERE agent_id = ${agentId} AND id = 1
  `.pipe(
    Effect.map(rows => rows[0]?.text ?? DEFAULT_INSTRUCTIONS),
    Effect.mapError(storeError('InstructionsTool.show')),
  )

export const instructionsTool = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  const run = Effect.fn('InstructionsTool.run')(function* (args: string, context: ToolContext) {
    const input = yield* decodeToolArguments('instructions', InstructionsInput, args)
    if (input.action !== 'show') yield* requireWebOrigin('changing instructions', context)

    if (input.action === 'show') {
      const text = yield* readInstructions(sql, context.agentId).pipe(Effect.mapError(asToolError))
      return { content: text }
    }

    if (input.action === 'reset') {
      yield* sql`
        DELETE FROM instructions
        WHERE agent_id = ${context.agentId} AND id = 1
      `.pipe(Effect.mapError(storeError('InstructionsTool.reset')), Effect.mapError(asToolError))
      return { content: 'instructions reset' }
    }

    const text = input.text
    if (text === undefined || text.trim() === '') {
      return yield* new ToolError({ message: 'Instructions cannot be blank' })
    }
    yield* sql`
      INSERT OR REPLACE INTO instructions (agent_id, id, text)
      VALUES (${context.agentId}, 1, ${text})
    `.pipe(Effect.mapError(storeError('InstructionsTool.set')), Effect.mapError(asToolError))
    return { content: 'instructions set' }
  })

  return {
    spec: {
      name: 'instructions',
      description:
        'Show, set or reset the instructions at the top of every chat turn. set and reset are web-chat only.',
      inputSchema:
        '{"type":"object","properties":{"action":{"type":"string","enum":["show","set","reset"],"description":"What to do"},"text":{"type":"string","description":"New instructions for set"}},"required":["action"]}',
    },
    scopes: ['task'],
    run,
  } satisfies Tool
})
