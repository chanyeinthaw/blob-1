import { Context, type Effect } from 'effect'
import type { SqlError } from 'effect/sql'
export interface Part {
  l: number
  i: number
}
export interface View {
  parts: readonly Part[]
  batch: boolean
}
export type Kind = 'user' | 'work' | 'assistant' | 'tool' | 'echo'
export interface MemoryRow {
  i: number
  kind: Kind
  text: string
  size: number
  date: string
  meta: string | null
  more: number
}

type Read<A> = Effect.Effect<A, SqlError.SqlError>
export interface MemoryStorage {
  readonly transaction: <A, E, R>(
    body: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | SqlError.SqlError, R>
  readonly count: Read<number>
  readonly nodes: Read<readonly (Part & { text: string })[]>
  readonly message: (id: number) => Read<MemoryRow | undefined>
  readonly load: (name: 'chat' | 'seen') => Read<View>
  readonly persist: (name: 'chat' | 'seen', old: View, next: View) => Read<void>
  readonly cursor: (destination: number) => Read<string | undefined>
  readonly advanceCursor: (destination: number, message: string) => Read<void>
  readonly insertNode: (part: Part, text: string, size: number) => Read<void>
  readonly insertMessage: (row: MemoryRow) => Read<void>
}
export class MemoryStore extends Context.Service<MemoryStore, MemoryStorage>()(
  '@blob-1/storage/memory/MemoryStore',
) {}
