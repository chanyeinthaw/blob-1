import { Effect, Schema } from 'effect'

import { ToolError, type ToolContext } from '../toolkit/Tool.ts'

export const decodeToolArguments = <S extends Schema.Constraint>(
  name: string,
  schema: S,
  args: string,
) =>
  Schema.decodeEffect(Schema.fromJsonString(schema))(args).pipe(
    Effect.mapError(
      error => new ToolError({ message: `Invalid arguments for tool "${name}": ${error.message}` }),
    ),
  )

export const asToolError = (error: { readonly message: string }) =>
  new ToolError({ message: error.message })

export const requireWebOrigin = (action: string, context: ToolContext) =>
  context.origin === 'web'
    ? Effect.void
    : Effect.fail(
        new ToolError({
          message: `${action} is allowed only from web chat; ask for this change there`,
        }),
      )
