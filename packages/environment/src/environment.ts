import { Context, type Effect, type Schema, type Scope } from 'effect'
import type { ChildProcessSpawner } from 'effect/process'
import type { Problem } from '@blob-1/shared'
type FileTool<A = string> = (input: Schema.JsonObject) => Effect.Effect<A, Problem>
export interface ExecutionEnvironment {
  readonly read: FileTool<
    string | { content: string; images: readonly { mime: string; data: Uint8Array }[] }
  >
  readonly write: FileTool
  readonly edit: FileTool
  readonly bash: FileTool
  readonly command: (
    cmd: string,
  ) => Effect.Effect<ChildProcessSpawner.ChildProcessHandle, Problem, Scope.Scope>
}
export class Environment extends Context.Service<Environment, ExecutionEnvironment>()(
  '@blob-1/environment/environment',
) {}
