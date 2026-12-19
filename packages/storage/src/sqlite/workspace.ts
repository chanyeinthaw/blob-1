import { Context, Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
const repository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return {
    transaction: sql.withTransaction,
    attachSurface: (id: number, descriptor: string, content: string | null) =>
      sql`insert into web_surfaces values(${id},${descriptor},${content})`,
    surface: (include: number, id: number) =>
      sql<{
        content: string
        descriptor: string
      }>`select case when ${include} then content else '' end as content,descriptor from web_surfaces where message_id=${id} and content is not null`,
  }
})
export class WorkspaceStore extends Context.Service<
  WorkspaceStore,
  Effect.Success<typeof repository>
>()('@blob-1/storage/sqlite/workspace/WorkspaceStore') {}
export const WorkspaceStoreLive = Layer.effect(WorkspaceStore, repository)
