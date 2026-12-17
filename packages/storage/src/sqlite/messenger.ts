import { Context, Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
import type { ChatMessage } from '@blob-1/contracts'
export interface Destination {
  messenger: string
  channel: string
  thread: string
  dm: number
}
const repository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return {
    transaction: sql.withTransaction,
    forgetInbox: (messenger: string, messages: readonly string[]) =>
      sql`delete from inbox_pending where messenger=${messenger} and message_id in ${sql.in(messages)}`,
    acceptsImages: (provider: string, model: string) =>
      sql`select 1 from model_images where provider=${provider} and model=${model}`,
    destination: ({
      messenger,
      channel,
      thread,
      dm,
    }: {
      messenger: string
      channel: string
      thread: string
      dm: number
    }) =>
      sql<{
        id: number
      }>`insert into destinations(messenger,channel,thread,dm) values(${messenger},${channel},${thread},${dm}) on conflict(messenger,channel,thread) do update set dm=excluded.dm returning id`,
    resolve: (id: number) =>
      sql<Destination>`select messenger,channel,thread,dm from destinations where id=${id}`,
    saveMessage: (bot: number, text: string, now: number, group: string | null) =>
      sql<{
        id: number
      }>`insert into web_messages(bot,text,created_at,group_key) values(${bot},${text},${now},${group}) returning id`,
    attachImages: (id: number, names: string) => sql`insert into web_images values(${id},${names})`,
    history: (before: number, limit: number) =>
      sql<
        Omit<ChatMessage, 'bot' | 'ui'> & {
          bot: number
          names: string | null
          descriptor: string | null
        }
      >`select id,bot,text,created_at createdAt,group_key "group",descriptor,names from web_messages left join web_surfaces on web_surfaces.message_id=id left join web_images on web_images.message_id=id where id<${before} order by id desc limit ${limit}`,
    search: (query: string, limit: number) =>
      sql`select * from web_messages where instr(lower(text),${query})>0 order by id desc limit ${limit}`,
    message: (id: number) => sql`select * from web_messages where id=${id}`,
  }
})
export class MessengerStore extends Context.Service<
  MessengerStore,
  Effect.Success<typeof repository>
>()('@blob-1/storage/sqlite/messenger/MessengerStore') {}
export const MessengerStoreLive = Layer.effect(MessengerStore, repository)
