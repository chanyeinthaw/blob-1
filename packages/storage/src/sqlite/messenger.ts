import { Context, Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
export interface Destination {
  messenger: string
  channel: string
  thread: string
  dm: number
}
export interface WebMessageRow {
  readonly id: number
  readonly bot: number
  readonly text: string
  readonly createdAt: number
  readonly group: string | null
  readonly names: string | null
  readonly descriptor: string | null
  readonly quoteId: number | null
  readonly quoteBot: number | null
  readonly quoteHome: number | null
  readonly quoteTitle: string | null
  readonly quoteText: string | null
  readonly quoteCreatedAt: number | null
}
export interface InboxMessageRow {
  readonly id: number
  readonly bot: number
  readonly title: string | null
  readonly text: string
  readonly createdAt: number
  readonly group: string | null
  readonly readAt: number | null
  readonly names: string | null
  readonly files: string | null
  readonly descriptor: string | null
  readonly replyCount: number
}
export interface RawWebMessage {
  readonly id: number
  readonly bot: number
  readonly title: string | null
  readonly text: string
  readonly created_at: number
  readonly group_key: string | null
  readonly home: number
  readonly read_at: number | null
  readonly quote_id: number | null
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
    saveMessage: (
      bot: number,
      text: string,
      now: number,
      group: string | null,
      home = 0,
      quoteId: number | null = null,
      title: string | null = null,
    ) =>
      sql<{
        id: number
      }>`insert into web_messages(bot,text,created_at,group_key,home,quote_id,title) values(${bot},${text},${now},${group},${home},${quoteId},${title}) returning id`,
    attachImages: (id: number, names: string) => sql`insert into web_images values(${id},${names})`,
    attachFiles: (id: number, files: string) =>
      sql`insert into web_attachments values(${id},${files})`,
    history: (before: number, limit: number) =>
      sql<WebMessageRow>`select m.id,m.bot,m.text,m.created_at createdAt,m.group_key "group",s.descriptor,i.names,q.id quoteId,q.bot quoteBot,q.home quoteHome,q.title quoteTitle,q.text quoteText,q.created_at quoteCreatedAt from web_messages m left join web_surfaces s on s.message_id=m.id left join web_images i on i.message_id=m.id left join web_messages q on q.id=m.quote_id where m.home=0 and m.id<${before} order by m.id desc limit ${limit}`,
    inbox: (before: number, limit: number) =>
      sql<InboxMessageRow>`select m.id,m.bot,m.title,m.text,m.created_at createdAt,m.group_key "group",m.read_at readAt,s.descriptor,i.names,f.files,(select count(*) from web_messages r where r.quote_id=m.id) replyCount from web_messages m left join web_surfaces s on s.message_id=m.id left join web_images i on i.message_id=m.id left join web_attachments f on f.message_id=m.id where m.home=1 and m.read_at is null and m.id<${before} order by m.id desc limit ${limit}`,
    inboxItem: (id: number) =>
      sql<InboxMessageRow>`select m.id,m.bot,m.title,m.text,m.created_at createdAt,m.group_key "group",m.read_at readAt,s.descriptor,i.names,f.files,(select count(*) from web_messages r where r.quote_id=m.id) replyCount from web_messages m left join web_surfaces s on s.message_id=m.id left join web_images i on i.message_id=m.id left join web_attachments f on f.message_id=m.id where m.home=1 and m.id=${id}`,
    unreadInboxCount: () =>
      sql<{
        count: number
      }>`select count(*) count from web_messages where home=1 and read_at is null`,
    markInboxRead: (id: number, at: number) =>
      sql`update web_messages set read_at=${at} where id=${id} and home=1 and read_at is null`,
    markAllInboxRead: (at: number) =>
      sql`update web_messages set read_at=${at} where home=1 and read_at is null`,
    search: (query: string, limit: number) =>
      sql<RawWebMessage>`select * from web_messages where instr(lower(text),${query})>0 order by id desc limit ${limit}`,
    message: (id: number) => sql<RawWebMessage>`select * from web_messages where id=${id}`,
  }
})
export class MessengerStore extends Context.Service<
  MessengerStore,
  Effect.Success<typeof repository>
>()('@blob-1/storage/sqlite/messenger/MessengerStore') {}
export const MessengerStoreLive = Layer.effect(MessengerStore, repository)
