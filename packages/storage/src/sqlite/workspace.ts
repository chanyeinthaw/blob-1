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
    workspace: () => sql<{ state: string }>`select state from live_workspace where id=1`,
    descriptor: (message: number) =>
      sql<{
        descriptor: string
      }>`select descriptor from web_surfaces where message_id=${message}`,
    saveWorkspace: (state: string) =>
      sql`insert or replace into live_workspace(id,state) values(1,${state})`,
    updateSurface: (content: string, message: number) =>
      sql`update web_surfaces set content=${content} where message_id=${message}`,
    chatWindow: (id: string) => sql<{
      message: number
      title: string
    }>`select message_id as message, json_extract(descriptor,'$.title') as title
    from web_surfaces where content is not null and json_extract(descriptor,'$.component')='OpenUI'
    and json_extract(descriptor,'$.storage')=${id} order by message_id desc limit 1`,
  }
})
export class WorkspaceStore extends Context.Service<
  WorkspaceStore,
  Effect.Success<typeof repository>
>()('@blob-1/storage/sqlite/workspace/WorkspaceStore') {}
export const WorkspaceStoreLive = Layer.effect(WorkspaceStore, repository)
