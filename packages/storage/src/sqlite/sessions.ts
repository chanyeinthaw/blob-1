import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import type { Slot } from '@blob-1/contracts'
import { problem } from '@blob-1/shared'
import { json } from '@blob-1/shared/encoding'
import { Details, type Entry, type Image } from '../sessions.ts'
export const sessionStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const details = Schema.decodeUnknownEffect(Schema.fromJsonString(Details))
  const history = Effect.fn('history')(function* (name: string) {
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
    return entries
  })
  const appendEntry = Effect.fn('appendEntry')(function* (
    name: string,
    m: Omit<Entry, 'position'>,
  ) {
    const session = 'task:' + name
    const extra = m.details ? yield* json(m.details) : null
    const [saved] = yield* sql<{
      position: number
    }>`insert into messages(session_id,position,role,content,tool_call_id,tool_name,details) select ${session},coalesce(max(position),-1)+1,${m.role},${m.content},${m.tool_call_id ?? null},${m.tool_name ?? null},${extra} from messages where session_id=${session} returning position`
    if (!saved) return yield* problem('Failed to save task message')
    for (const [i, image] of (m.images ?? []).entries())
      yield* sql`insert into message_images values(${session},${saved.position},${i},${image.mime},${image.data})`
  })
  const create = Effect.fn('Task.create')(function* (
    task: { name: string; choice: Slot },
    content: string,
  ) {
    const { name, choice } = task
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`insert into sessions(id) values(${'task:' + name})`
        yield* sql`insert into task_choices values(${name},${choice.provider},${choice.model},${choice.reasoning})`
        yield* sql`insert into messages(session_id,position,role,content) values(${'task:' + name},0,'user',${content})`
      }),
    )
  })
  const transcript = Effect.fn('Sessions.transcript')(function* (name: string) {
    const rows = yield* sql<
      Pick<Entry, 'role' | 'content' | 'tool_name'>
    >`select role,content,tool_name from messages where session_id=${'task:' + name} order by position`
    if (!rows.length) return yield* problem('Unknown task: ' + name)
    return rows
  })

  return {
    create,
    history,
    appendEntry,
    transcript,
    transaction: sql.withTransaction,
    choices: sql<Slot & { id: string }>`select * from task_choices order by rowid desc`,
    choice: (name: string) =>
      sql<Slot>`select provider,model,reasoning from task_choices where id=${name}`.pipe(
        Effect.map(rows => rows[0]),
      ),
    usage: (name: string) =>
      sql<{
        tokens: number
        boundary: number
      }>`select usage_tokens tokens,usage_boundary boundary from sessions where id=${'task:' + name} and usage_tokens is not null`.pipe(
        Effect.map(rows => rows[0]),
      ),
    saveUsage: (name: string, used: number, boundary: number) =>
      sql`update sessions set usage_tokens=${used},usage_boundary=${boundary} where id=${'task:' + name}`.pipe(
        Effect.asVoid,
      ),
    resetUsage: (name: string) =>
      sql`update sessions set usage_tokens=null,usage_boundary=null where id=${'task:' + name}`.pipe(
        Effect.asVoid,
      ),
    acceptsImages: (choice: Slot) =>
      sql`select 1 from model_images where provider=${choice.provider} and model=${choice.model}`.pipe(
        Effect.map(rows => rows.length > 0),
      ),
  }
})
