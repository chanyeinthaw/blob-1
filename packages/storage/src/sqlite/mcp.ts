import { Context, Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
export interface Server {
  id: string
  transport: 'stdio' | 'http'
  command: string | null
  args: string
  env: string
  url: string | null
  headers: string
  enabled: number
  credentials: string | null
}
const repository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return {
    list: () =>
      sql<Server>`select s.*,t.credentials from mcp_servers s left join mcp_tokens t on t.server=s.id order by s.id`,
    insert: ({
      id,
      transport,
      command,
      args,
      env,
      url,
      headers,
      enabled,
    }: {
      id: string
      transport: string
      command: string | null
      args: string
      env: string
      url: string | null
      headers: string
      enabled: number
    }) =>
      sql`insert into mcp_servers(id,transport,command,args,env,url,headers,enabled) values(${id},${transport},${command},${args},${env},${url},${headers},${enabled})`,
    setEnabled: (enabled: number, id: string) =>
      sql`update mcp_servers set enabled=${enabled} where id=${id}`,
    remove: (id: string) => sql`delete from mcp_servers where id=${id}`,
    clearToken: (id: string) => sql`delete from mcp_tokens where server=${id}`,
    serverUrl: (id: string) =>
      sql<{
        url: string
      }>`select url from mcp_servers where transport='http' and id=${id}`,
    start: ({
      state,
      id,
      sealed,
      now,
    }: {
      state: string
      id: string
      sealed: string
      now: number
    }) => sql`insert into mcp_oauth_states values(${state},${id},${sealed},${now})`,
    token: (id: string) =>
      sql<{ credentials: string }>`select credentials from mcp_tokens where server=${id}`,
    saveToken: (id: string, sealed: string, registration: string) =>
      sql`insert or replace into mcp_tokens values(${id},${sealed},${registration})`,
    consume: (state: string | null, since: number) =>
      sql<{
        server: string
        state: string
      }>`delete from mcp_oauth_states where csrf=${state} and created>${since} returning server,state`,
    registration: (id: string) =>
      sql<{
        registration: string
        url: string
      }>`select t.registration,s.url from mcp_tokens t join mcp_servers s on s.id=t.server where t.server=${id}`,
  }
})
export class McpStore extends Context.Service<McpStore, Effect.Success<typeof repository>>()(
  '@blob-1/storage/sqlite/mcp/McpStore',
) {}
export const McpStoreLive = Layer.effect(McpStore, repository)
