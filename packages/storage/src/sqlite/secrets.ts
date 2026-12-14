import { Context, Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
import type { SecretItem } from '@blob-1/contracts'
const repository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return {
    transaction: sql.withTransaction,
    get: (name: string) => sql<{ value: string }>`select value from secrets where name=${name}`,
    put: (name: string, sealed: string, ts: number) =>
      sql`insert into secrets values(${name},${sealed},${ts},${ts}) on conflict(name) do update set value=excluded.value,updated_at=excluded.updated_at`,
    request: ({
      hash,
      name,
      label,
      expires,
      now,
    }: {
      hash: Uint8Array
      name: string
      label: string | null
      expires: number
      now: number
    }) => sql`insert into secret_requests values(${hash},${name},${label},${expires},${now})`,
    share: ({
      hash,
      id,
      token,
      name,
      label,
      value,
      expires,
      now,
    }: {
      hash: Uint8Array
      id: string
      token: string
      name: string
      label: string
      value: string
      expires: number
      now: number
    }) =>
      sql`insert into secret_shares values(${hash},${id},${token},${name},${label},${value},${expires},${now})`,
    shareToken: (id: string, now: number) =>
      sql<{
        token: string
      }>`select token from secret_shares where id=${id} and expires_at>${now}`,
    list: () =>
      sql<SecretItem>`select name,created_at createdAt,updated_at updatedAt from secrets order by name`,
    remove: (name: string) => sql`delete from secrets where name=${name}`,
    inspectLink: (reveal: boolean, hash: Uint8Array, now: number) =>
      sql<{
        name: string
        label: string | null
      }>`select name,label from ${sql(reveal ? 'secret_shares' : 'secret_requests')} where token_hash=${hash} and expires_at>${now}`,
    consumeLink: (reveal: boolean, hash: Uint8Array, now: number) =>
      sql<{
        name: string
        value: string
      }>`delete from ${sql(reveal ? 'secret_shares' : 'secret_requests')} where token_hash=${hash} and expires_at>${now} returning *`,
    appKey: () =>
      sql<{
        salt: Uint8Array
        canary: Uint8Array
      }>`select salt,canary from app_key`,
    initKey: (salt: Uint8Array, canary: Uint8Array) =>
      sql`insert into app_key values(1,${salt},${canary})`,
    sealedRows: (field: string, table: string) =>
      sql<{
        id: number
        value: string
      }>`select rowid id,${sql(field)} value from ${sql(table)} where ${sql(field)} is not null`,
    replaceSealed: ({
      table,
      field,
      value,
      id,
    }: {
      table: string
      field: string
      value: string
      id: number
    }) => sql`update ${sql(table)} set ${sql(field)}=${value} where rowid=${id}`,
    password: () => sql<{ hash: string }>`select hash from web_password`,
    savePassword: (hash: string) => sql`insert or replace into web_password values(1,${hash})`,
    resetSessions: () => sql`delete from web_sessions`,
    providerFields: () => sql<{ name: string }>`pragma table_info(providers)`,
    addApiKey: () => sql`alter table providers add column api_key text`,
    legacyProviders: () =>
      sql<{
        id: string
        api_key_env: string
      }>`select id,api_key_env from providers where api_key_env!=''`,
    upgradeProvider: (sealed: string, id: string) =>
      sql`update providers set api_key=${sealed} where id=${id}`,
    dropLegacyKey: () => sql`alter table providers drop column api_key_env`,
    initialized: () => sql`select id from app_key`,
    rotateKey: (salt: Uint8Array, canary: Uint8Array) =>
      sql`update app_key set salt=${salt},canary=${canary}`,
    createSession: ({
      digest,
      expires,
      now,
      hash,
    }: {
      digest: Uint8Array
      expires: number
      now: number
      hash: string
    }) =>
      sql`insert into web_sessions select ${digest},${expires},${now} where exists(select 1 from web_password where hash=${hash}) returning expires`,
    session: (digest: Uint8Array, now: number) =>
      sql<{
        renewed: number
      }>`select renewed from web_sessions where hash=${digest} and expires>${now}`,
    renewSession: (expires: number, now: number, digest: Uint8Array) =>
      sql`update web_sessions set expires=${expires},renewed=${now} where hash=${digest}`,
    logout: (digest: Uint8Array) => sql`delete from web_sessions where hash=${digest}`,
  }
})
export class SecretStore extends Context.Service<SecretStore, Effect.Success<typeof repository>>()(
  '@blob-1/storage/sqlite/secrets/SecretStore',
) {}
export const SecretStoreLive = Layer.effect(SecretStore, repository)
