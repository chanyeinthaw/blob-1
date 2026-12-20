import { AutomationStoreLive, discardDisabledInbox } from './automation.ts'
import { BackupStoreLive } from './backup.ts'
import { ExtensionStoreLive } from './extensions.ts'
import { ModelStoreLive } from './llm.ts'
import { McpStoreLive } from './mcp.ts'
import { MessengerStoreLive } from './messenger.ts'
import { SecretStoreLive } from './secrets.ts'
import { WorkspaceStoreLive } from './workspace.ts'
import { SkillStoreLive } from './skills.ts'
import { SessionStore } from '../sessions.ts'
import { MemoryStore } from '../memory.ts'
import { memoryStore } from './memory.ts'
import { sessionStore } from './sessions.ts'
import { Effect, Layer } from 'effect'
import ddl from './schema.sql' with { type: 'text' }
import { SqliteClient } from '@effect/sql-sqlite-bun'
import { SqlClient } from 'effect/sql'

const migrateExtensions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`alter table workers rename to extensions`
  yield* sql`alter table worker_kv rename to extension_kv`
  yield* sql`alter table extension_kv rename column worker_id to extension_id`
  yield* sql`update extensions set args=replace(args, '"/examples/reference-worker/worker.mjs"', '"/examples/reference-extension/extension.mjs"') where kind='local'`
  yield* sql`update pending_events set source='extension:' || substr(source,8) where source glob 'worker:*'`
  yield* sql`update inbox_pending set messenger='extension:' || substr(messenger,8) where messenger glob 'worker:*'`
  yield* sql`update inbox_batches set messenger='extension:' || substr(messenger,8) where messenger glob 'worker:*'`
  yield* sql`update bot_skill_modes set name='extension-dev' where name='worker-dev'`
})

const upgradeWebMessages = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const columns = new Set(
    (yield* sql<{ name: string }>`pragma table_info(web_messages)`).map(c => c.name),
  )
  if (!columns.has('thread_id'))
    yield* sql`alter table web_messages add column thread_id INTEGER REFERENCES web_messages(id) ON DELETE CASCADE`
  if (!columns.has('home'))
    yield* sql`alter table web_messages add column home INTEGER NOT NULL DEFAULT 0 CHECK (home IN (0, 1))`
  if (!columns.has('read_at')) yield* sql`alter table web_messages add column read_at INTEGER`
  if (!columns.has('quote_id'))
    yield* sql`alter table web_messages add column quote_id INTEGER REFERENCES web_messages(id) ON DELETE SET NULL`
  if (!columns.has('title')) yield* sql`alter table web_messages add column title TEXT`
  yield* sql`create index if not exists web_messages_home_id_idx on web_messages (home, id desc)`
  yield* sql`create index if not exists web_messages_thread_id_idx on web_messages (thread_id, id desc)`
  yield* sql`create index if not exists web_messages_quote_id_idx on web_messages (quote_id)`
})

const upgrade = Effect.fn('Database.upgrade')(function* (tables: Set<string>) {
  const sql = yield* SqlClient.SqlClient
  if (tables.has('identity')) {
    yield* sql`insert or ignore into instructions(id,text) select id,text from identity`
    yield* sql`drop table identity`
  }
  if (tables.has('attention')) {
    yield* sql`insert into pinned(text,until) select instruction,until from attention`
    yield* sql`drop table attention`
    yield* sql`drop table deferred_items`
    yield* sql`drop table attention_summary`
  }
  if (tables.has('home')) {
    yield* sql`insert or ignore into homes(messenger,target) select messenger,target from home where id=1`
    yield* sql`delete from home`
  }
  if (!tables.has('model_enabled')) {
    yield* sql`insert or ignore into model_enabled(provider,model)
 select refs.provider,refs.model from (
 select default_provider provider,default_model model from settings
 union select compaction_provider,compaction_model from settings
 union select default_provider,default_model from bot_models
 union select compaction_provider,compaction_model from bot_models
 union select utility_provider,utility_model from bot_models
 union select decision_provider,decision_model from bot_models
 ) refs join models m on m.provider=refs.provider and m.id=refs.model`
  }
  const columns = new Set(
    (yield* sql<{ name: string }>`pragma table_info(extensions)`).map(c => c.name),
  )
  if (!columns.has('origin'))
    yield* sql`alter table extensions add column origin TEXT NOT NULL DEFAULT 'agent' CHECK (origin IN ('builtin', 'agent'))`
  if (!columns.has('builtin_hash')) yield* sql`alter table extensions add column builtin_hash TEXT`
  yield* upgradeWebMessages
  if (!tables.has('web_reads')) {
    yield* sql`insert or ignore into web_reads(thread_id, last_read_id, dismissed_id)
      select 0, coalesce(max(id), 0), coalesce(max(id), 0) from web_messages where home=0 and thread_id is null`
    yield* sql`insert or ignore into web_reads(thread_id, last_read_id, dismissed_id)
      select thread_id, max(id), max(id) from web_messages where home=0 and thread_id is not null group by thread_id`
  } else {
    const readCols = new Set(
      (yield* sql<{ name: string }>`pragma table_info(web_reads)`).map(c => c.name),
    )
    if (!readCols.has('dismissed_id')) {
      yield* sql`alter table web_reads add column dismissed_id INTEGER NOT NULL DEFAULT 0`
      yield* sql`update web_reads set dismissed_id = last_read_id`
    }
  }
})
export const init = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`pragma foreign_keys=on`
  yield* sql`pragma synchronous=normal`
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const tables = new Set(
        (yield* sql<{ name: string }>`select name from sqlite_schema where type='table'`).map(
          r => r.name,
        ),
      )
      if (tables.has('workers')) yield* migrateExtensions
      const [existing] = yield* sql<{
        sql: string
      }>`select sql from sqlite_schema where name='extensions' and type='table'`
      const rebuild = existing && !existing.sql.includes("'ui'")
      if (rebuild) {
        yield* sql`alter table extension_kv rename to previous_extension_kv`
        yield* sql`alter table extensions rename to previous_extensions`
      }
      for (const statement of ddl
        .split(';')
        .map(s => s.trim())
        .filter(Boolean))
        yield* sql.unsafe(statement)
      if (rebuild) {
        yield* sql`insert into extensions(id,name,kind,command,args,cwd,token_hash,enabled,auto_restart,http_enabled,allowed_secrets,last_seen,created_at) select id,name,kind,command,args,cwd,token_hash,enabled,auto_restart,http_enabled,allowed_secrets,last_seen,created_at from previous_extensions`
        yield* sql`insert into extension_kv select extension_id,key,value,updated_at from previous_extension_kv`
        yield* sql`drop table previous_extension_kv`
        yield* sql`drop table previous_extensions`
      }
      yield* upgrade(tables)
      yield* discardDisabledInbox
    }),
  )
})

export const sqliteLayer = (directory: string) =>
  Layer.mergeAll(
    Layer.effect(SessionStore, sessionStore),
    Layer.effect(MemoryStore, memoryStore),
    Layer.effectDiscard(init),
    AutomationStoreLive,
    BackupStoreLive,
    ExtensionStoreLive,
    ModelStoreLive,
    McpStoreLive,
    MessengerStoreLive,
    SecretStoreLive,
    SkillStoreLive,
    WorkspaceStoreLive,
  ).pipe(Layer.provideMerge(SqliteClient.layer({ filename: directory + '/agent.db' })))
