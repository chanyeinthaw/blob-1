import { BunServices } from '@effect/platform-bun'
import { Effect, FileSystem, Path, Schema } from 'effect'

import type { Tool, ToolContext } from '../toolkit/Tool.ts'
import { decodeToolArguments, invalid, ioError, joinWorkspacePath } from './internal.ts'

const WriteInput = Schema.Struct({
  path: Schema.String,
  content: Schema.String,
})

const run = Effect.fn('Workspace.write.run')(function* (args: string, context: ToolContext) {
  const input = yield* decodeToolArguments('write', WriteInput, args)
  if (input.path === '') {
    return yield* invalid('Path cannot be empty')
  }
  const fs = yield* FileSystem.FileSystem
  const pathService = yield* Path.Path
  const resolved = yield* joinWorkspacePath(context.workspace, input.path)
  yield* fs
    .makeDirectory(pathService.dirname(resolved), { recursive: true })
    .pipe(Effect.mapError(ioError))
  yield* fs.writeFileString(resolved, input.content).pipe(Effect.mapError(ioError))
  return { content: `Successfully wrote to ${input.path}` }
}, Effect.provide(BunServices.layer))

export const writeTool: Tool = {
  spec: {
    name: 'write',
    description:
      "Write content to a file. Creates the file if it doesn't exist, overwrites if it does. Automatically creates parent directories.",
    inputSchema:
      '{"type":"object","required":["path","content"],"properties":{"path":{"type":"string","description":"Path to the file to write (relative or absolute)"},"content":{"type":"string","description":"Content to write to the file"}}}',
  },
  scopes: ['task'],
  run,
}
