import { Context, Schema, type Effect } from 'effect'
import type { SqlError } from 'effect/sql'
import type { Slot } from '@blob-1/contracts'
import type { Problem } from '@blob-1/shared'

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

type Query<A> = Effect.Effect<A, SqlError.SqlError | Problem | Schema.SchemaError>
export interface SessionStorage {
  readonly transaction: <A, E, R>(
    body: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | SqlError.SqlError, R>
  readonly create: (task: { name: string; choice: Slot }, content: string) => Query<void>
  readonly history: (name: string) => Query<readonly Entry[]>
  readonly appendEntry: (name: string, entry: Omit<Entry, 'position'>) => Query<void>
  readonly transcript: (
    name: string,
  ) => Query<readonly Pick<Entry, 'role' | 'content' | 'tool_name'>[]>
  readonly choices: Query<readonly (Slot & { id: string })[]>
  readonly choice: (name: string) => Query<Slot | undefined>
  readonly usage: (name: string) => Query<{ tokens: number; boundary: number } | undefined>
  readonly saveUsage: (name: string, used: number, boundary: number) => Query<void>
  readonly resetUsage: (name: string) => Query<void>
  readonly acceptsImages: (choice: Slot) => Query<boolean>
}
export class SessionStore extends Context.Service<SessionStore, SessionStorage>()(
  '@blob-1/storage/sessions/SessionStore',
) {}
