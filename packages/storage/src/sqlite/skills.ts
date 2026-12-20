import { Context, Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
import type { SkillMode } from '@blob-1/contracts'
import type { Asset } from '@blob-1/shared/archive'
const repository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return {
    transaction: sql.withTransaction,
    save: (name: string, description: string, hash: string) =>
      sql`insert or replace into skills values(${name},${description},${hash})`,
    file: ({
      name,
      path,
      mode,
      content,
    }: {
      name: string
      path: string
      mode: number
      content: Uint8Array
    }) => sql`insert into skill_files values(${name},${path},${mode},${content})`,
    files: (name: string) =>
      sql<Asset>`select path,mode,content from skill_files where skill=${name} order by path`,
    removeOldCanvas: () => sql`delete from skills where name='canvas-ui'
    and description like 'Launch extension Mini Apps and send interactive windows%'
    returning name`,
    removeOldWorkspaceUi: () => sql`delete from skills where name='workspace-ui'
    and description like 'Send interactive OpenUI cards%'
    returning name`,
    removeOldWorker: () => sql`delete from skills where name='worker-dev'
    and description like 'Develop, register, supervise, and debug Blob-1 workers over /ws/worker%'
    returning name`,
    managed: () =>
      sql<{
        name: string
      }>`select name from skills where name != 'extension-dev'`,
    modes: () =>
      sql<{
        name: string
        mode: SkillMode
      }>`select name,mode from bot_skill_modes where bot_id='default'`,
    list: () =>
      sql<{
        name: string
        description: string
      }>`select name,description from skills`,
    remove: (name: string) => sql`delete from skills where name=${name}`,
    clearMode: (name: string) =>
      sql`delete from bot_skill_modes where bot_id='default' and name=${name}`,
    setMode: (name: string, mode: string) =>
      sql`insert or replace into bot_skill_modes values('default',${name},${mode})`,
  }
})
export class SkillStore extends Context.Service<SkillStore, Effect.Success<typeof repository>>()(
  '@blob-1/storage/sqlite/skills/SkillStore',
) {}
export const SkillStoreLive = Layer.effect(SkillStore, repository)
