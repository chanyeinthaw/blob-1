import { Context, Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
import type { ExtensionKind, ExtensionOrigin } from '@blob-1/contracts'
export interface ExtensionRow {
  id: string
  name: string
  kind: ExtensionKind
  origin: ExtensionOrigin
  builtin_hash: string | null
  command: string | null
  args: string
  cwd: string | null
  enabled: number
  auto_restart: number
  http_enabled: number
  allowed_secrets: string
  last_seen: number | null
  created_at: number
}
const repository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return {
    httpEnabled: (id: string) => sql`select 1 from extensions where id=${id} and http_enabled=1`,
    secretExists: (name: string) => sql`select 1 from secrets where name=${name}`,
    entries: (id: string, prefix: string) =>
      sql<{
        key: string
        value: string
        updated_at: number
      }>`select key,value,updated_at from extension_kv where extension_id=${id} and substr(key,1,length(${prefix}))=${prefix} order by key`,
    get: (id: string, key: string) =>
      sql<{
        value: string
      }>`select value from extension_kv where extension_id=${id} and key=${key}`,
    deleteKey: (id: string, key: string) =>
      sql`delete from extension_kv where extension_id=${id} and key=${key} returning key`,
    set: ({ id, key, value, now }: { id: string; key: string; value: string; now: number }) =>
      sql`insert or replace into extension_kv values(${id},${key},${value},${now})`,
    pushInbox: ({
      messenger,
      channel,
      location,
      token,
      author,
      date,
      text,
    }: {
      messenger: string
      channel: string
      location: string
      token: string
      author: string
      date: string
      text: string
    }) =>
      sql`insert into inbox_pending
          select ${messenger},'',${channel},${location},'',${token},${author},${date},${text},'[]'
          from checkin where discord_inbox=1 returning rowid`.pipe(
        Effect.map(rows => rows.length > 0),
      ),
    allowedSecrets: (id: string) =>
      sql<{
        allowed_secrets: string
      }>`select allowed_secrets from extensions where id=${id}`,
    setHttp: (enabled: number, id: string) =>
      sql`update extensions set http_enabled=${enabled} where id=${id}`,
    enable: (id: string) => sql`update extensions set enabled=1 where id=${id}`,
    disable: (id: string) => sql`update extensions set enabled=0 where id=${id}`,
    list: () => sql<ExtensionRow>`select * from extensions order by id`,
    remove: (id: string) => sql`delete from extensions where id=${id}`,
    setSecrets: (secrets: string, id: string) =>
      sql`update extensions set allowed_secrets=${secrets} where id=${id}`,
    startup: () =>
      sql<{
        id: string
      }>`select id from extensions where kind in ('thread','local') and enabled=1`,
    byId: (id: string) => sql<ExtensionRow>`select * from extensions where id=${id}`,
    rotate: (hash: Uint8Array, id: string) =>
      sql`update extensions set token_hash=${hash} where id=${id} and kind!='thread' returning id`,
    insert: ({
      id,
      name,
      kind,
      command,
      args,
      cwd,
      token,
      autoRestart,
      http,
      secrets,
      enabled,
      now,
    }: {
      id: string
      name: string
      kind: string
      command: string | null
      args: string
      cwd: string | null
      token: Uint8Array | null
      autoRestart: number
      http: number
      secrets: string
      enabled?: number
      now: number
    }) =>
      sql`insert into extensions(id,name,kind,origin,command,args,cwd,token_hash,enabled,auto_restart,http_enabled,allowed_secrets,created_at) values(${id},${name},${kind},'agent',${command},${args},${cwd},${token},${enabled ?? 1},${autoRestart},${http},${secrets},${now})`,
    insertBuiltin: ({
      id,
      name,
      kind,
      hash,
      now,
    }: {
      id: string
      name: string
      kind: ExtensionKind
      hash: string
      now: number
    }) =>
      sql`insert into extensions(id,name,kind,origin,builtin_hash,enabled,auto_restart,http_enabled,allowed_secrets,created_at) values(${id},${name},${kind},'builtin',${hash},0,1,0,'[]',${now})`,
    updateBuiltin: ({
      id,
      name,
      kind,
      hash,
    }: {
      id: string
      name: string
      kind: ExtensionKind
      hash: string
    }) =>
      sql`update extensions set name=${name},kind=${kind},builtin_hash=${hash} where id=${id} and origin='builtin'`,
    seen: (now: number, id: string) => sql`update extensions set last_seen=${now} where id=${id}`,
    byToken: (hash: Uint8Array) =>
      sql<ExtensionRow>`select * from extensions where enabled=1 and kind in ('local','remote') and token_hash=${hash}`,
  }
})
export class ExtensionStore extends Context.Service<
  ExtensionStore,
  Effect.Success<typeof repository>
>()('@blob-1/storage/sqlite/extensions/ExtensionStore') {}
export const ExtensionStoreLive = Layer.effect(ExtensionStore, repository)
