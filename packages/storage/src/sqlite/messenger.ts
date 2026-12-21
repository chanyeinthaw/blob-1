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
  readonly threadId: number | null
  readonly threadTitle: string | null
  readonly replyCount: number
  readonly unreadCount: number
  readonly lastReplyAt: number | null
  readonly names: string | null
  readonly descriptor: string | null
  readonly quoteId: number | null
  readonly quoteBot: number | null
  readonly quoteHome: number | null
  readonly quoteTitle: string | null
  readonly quoteText: string | null
  readonly quoteCreatedAt: number | null
}
export interface WebThreadRow {
  readonly id: number
  readonly title: string | null
  readonly text: string
  readonly replyCount: number
  readonly lastReplyAt: number
}
export interface UnreadThreadRow {
  readonly id: number
  readonly title: string | null
  readonly starterText: string
  readonly latestText: string
  readonly latestId: number
  readonly latestAt: number
  readonly unreadCount: number
  readonly replyCount: number
}
export interface LatestNotificationRow {
  readonly id: number
  readonly home: number
  readonly threadId: number | null
  readonly title: string | null
  readonly threadTitle: string | null
  readonly text: string
  readonly descriptor: string | null
}
export interface PushVapidRow {
  readonly publicKey: string
  readonly privateKey: string
}
export interface PushSubscriptionRow {
  readonly endpoint: string
  readonly p256dh: string
  readonly auth: string
  readonly createdAt: number
}
export interface InboxMessageRow {
  readonly id: number
  readonly bot: number
  readonly title: string | null
  readonly text: string
  readonly createdAt: number
  readonly readAt: number | null
  readonly seenAt: number | null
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
  readonly thread_id: number | null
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
      home = 0,
      quoteId: number | null = null,
      title: string | null = null,
      threadId: number | null = null,
    ) =>
      sql<{
        id: number
      }>`insert into web_messages(bot,text,created_at,home,quote_id,title,thread_id) values(${bot},${text},${now},${home},${quoteId},${title},${threadId}) returning id`,
    setTitle: (id: number, title: string) =>
      sql`update web_messages set title=${title} where id=${id} and home=0 and title is null`,
    attachImages: (id: number, names: string) => sql`insert into web_images values(${id},${names})`,
    attachFiles: (id: number, files: string) =>
      sql`insert into web_attachments values(${id},${files})`,
    chatMessage: (id: number) =>
      sql<WebMessageRow>`select m.id,m.bot,m.text,m.created_at createdAt,m.thread_id threadId,m.title threadTitle,(select count(*) from web_messages r where r.thread_id=m.id) replyCount,(select count(*) from web_messages r where r.thread_id=m.id and r.bot=1 and r.id>coalesce((select last_read_id from web_reads where thread_id=m.id),0)) unreadCount,(select max(r.created_at) from web_messages r where r.thread_id=m.id) lastReplyAt,s.descriptor,i.names,q.id quoteId,q.bot quoteBot,q.home quoteHome,q.title quoteTitle,q.text quoteText,q.created_at quoteCreatedAt from web_messages m left join web_surfaces s on s.message_id=m.id left join web_images i on i.message_id=m.id left join web_messages q on q.id=m.quote_id where m.home=0 and m.id=${id}`,
    history: (before: number, limit: number) =>
      sql<WebMessageRow>`select m.id,m.bot,m.text,m.created_at createdAt,m.thread_id threadId,m.title threadTitle,(select count(*) from web_messages r where r.thread_id=m.id) replyCount,(select count(*) from web_messages r where r.thread_id=m.id and r.bot=1 and r.id>coalesce((select last_read_id from web_reads where thread_id=m.id),0)) unreadCount,(select max(r.created_at) from web_messages r where r.thread_id=m.id) lastReplyAt,s.descriptor,i.names,q.id quoteId,q.bot quoteBot,q.home quoteHome,q.title quoteTitle,q.text quoteText,q.created_at quoteCreatedAt from web_messages m left join web_surfaces s on s.message_id=m.id left join web_images i on i.message_id=m.id left join web_messages q on q.id=m.quote_id where m.home=0 and m.thread_id is null and m.id<${before} order by m.id desc limit ${limit}`,
    threadHistory: (threadId: number, before: number, limit: number) =>
      sql<WebMessageRow>`select m.id,m.bot,m.text,m.created_at createdAt,m.thread_id threadId,m.title threadTitle,0 replyCount,0 unreadCount,null lastReplyAt,s.descriptor,i.names,q.id quoteId,q.bot quoteBot,q.home quoteHome,q.title quoteTitle,q.text quoteText,q.created_at quoteCreatedAt from web_messages m left join web_surfaces s on s.message_id=m.id left join web_images i on i.message_id=m.id left join web_messages q on q.id=m.quote_id where m.home=0 and m.thread_id=${threadId} and m.id<${before} order by m.id desc limit ${limit}`,
    threadReplyCount: (threadId: number) =>
      sql<{ count: number }>`select count(*) count from web_messages where thread_id=${threadId}`,
    threadMaxId: (threadId: number) =>
      sql<{
        id: number
      }>`select coalesce(max(id), 0) id from web_messages where thread_id=${threadId}`,
    readCursor: (threadId: number) =>
      sql<{
        lastReadId: number
        dismissedId: number
      }>`select last_read_id lastReadId, dismissed_id dismissedId from web_reads where thread_id=${threadId}`,
    markChatRead: (threadId: number, upToId: number) =>
      sql`insert into web_reads(thread_id, last_read_id, dismissed_id) values(${threadId}, ${upToId}, 0) on conflict(thread_id) do update set last_read_id=max(web_reads.last_read_id, excluded.last_read_id)`,
    dismissThread: (threadId: number, upToId: number) =>
      sql`insert into web_reads(thread_id, last_read_id, dismissed_id) values(${threadId}, ${upToId}, ${upToId}) on conflict(thread_id) do update set last_read_id=max(web_reads.last_read_id, excluded.last_read_id), dismissed_id=max(web_reads.dismissed_id, excluded.dismissed_id)`,
    unreadMainChatCount: () =>
      sql<{
        count: number
      }>`select count(*) count from web_messages where home=0 and thread_id is null and bot=1 and id>coalesce((select last_read_id from web_reads where thread_id=0),0)`,
    inboxThreads: () =>
      sql<UnreadThreadRow>`select m.id,m.title,m.text starterText,coalesce((select r2.text from web_messages r2 where r2.thread_id=m.id order by r2.id desc limit 1),'') latestText,max(r.id) latestId,max(r.created_at) latestAt,(select count(*) from web_messages r1 where r1.thread_id=m.id and r1.bot=1 and r1.id>coalesce(rd.last_read_id,0)) unreadCount,(select count(*) from web_messages r3 where r3.thread_id=m.id) replyCount from web_messages r join web_messages m on m.id=r.thread_id left join web_reads rd on rd.thread_id=m.id where m.home=0 and r.bot=1 and r.id>coalesce(rd.dismissed_id,0) group by m.id order by latestId desc`,
    doneThreads: () =>
      sql<UnreadThreadRow>`select m.id,m.title,m.text starterText,coalesce((select r2.text from web_messages r2 where r2.thread_id=m.id order by r2.id desc limit 1),'') latestText,max(r.id) latestId,max(r.created_at) latestAt,0 unreadCount,(select count(*) from web_messages r3 where r3.thread_id=m.id) replyCount from web_messages r join web_messages m on m.id=r.thread_id join web_reads rd on rd.thread_id=m.id where m.home=0 and r.bot=1 group by m.id having max(r.id)<=rd.dismissed_id order by latestId desc`,
    searchInboxThreads: (query: string, limit: number) =>
      sql<
        UnreadThreadRow & { dismissedId: number }
      >`select m.id,m.title,m.text starterText,coalesce((select r2.text from web_messages r2 where r2.thread_id=m.id order by r2.id desc limit 1),'') latestText,max(r.id) latestId,max(r.created_at) latestAt,(select count(*) from web_messages r1 where r1.thread_id=m.id and r1.bot=1 and r1.id>coalesce(rd.last_read_id,0)) unreadCount,(select count(*) from web_messages r3 where r3.thread_id=m.id) replyCount,coalesce(rd.dismissed_id,0) dismissedId from web_messages r join web_messages m on m.id=r.thread_id left join web_reads rd on rd.thread_id=m.id where m.home=0 and r.bot=1 and (instr(lower(coalesce(m.title,'')),${query})>0 or instr(lower(m.text),${query})>0 or exists (select 1 from web_messages rs where rs.thread_id=m.id and instr(lower(rs.text),${query})>0)) group by m.id order by latestId desc limit ${limit}`,
    unreadThreadCount: () =>
      sql<{
        count: number
      }>`select count(*) count from (select r.thread_id from web_messages r join web_messages m on m.id=r.thread_id left join web_reads rd on rd.thread_id=m.id where m.home=0 and r.bot=1 and r.id>coalesce(rd.last_read_id,0) group by r.thread_id)`,
    unreadThreadById: (threadId: number) =>
      sql<
        UnreadThreadRow & { dismissedId: number }
      >`select m.id,m.title,m.text starterText,coalesce((select r2.text from web_messages r2 where r2.thread_id=m.id order by r2.id desc limit 1),'') latestText,coalesce(max(r.id),m.id) latestId,coalesce(max(r.created_at),m.created_at) latestAt,(select count(*) from web_messages r1 where r1.thread_id=m.id and r1.bot=1 and r1.id>coalesce((select last_read_id from web_reads where thread_id=m.id),0)) unreadCount,count(r.id) replyCount,coalesce((select dismissed_id from web_reads where thread_id=m.id),0) dismissedId from web_messages m left join web_messages r on r.thread_id=m.id where m.home=0 and m.thread_id is null and m.id=${threadId} group by m.id`,
    reopenThread: (threadId: number) =>
      sql`insert into web_reads(thread_id, last_read_id, dismissed_id) values(${threadId}, 0, 0) on conflict(thread_id) do update set dismissed_id=0`,
    dismissAllThreads: () =>
      sql`insert into web_reads(thread_id, last_read_id, dismissed_id) select thread_id, max(id), max(id) from web_messages where home=0 and thread_id is not null group by thread_id on conflict(thread_id) do update set last_read_id=max(web_reads.last_read_id, excluded.last_read_id), dismissed_id=max(web_reads.dismissed_id, excluded.dismissed_id)`,
    latestBotNotification: () =>
      sql<LatestNotificationRow>`select m.id,m.home,m.thread_id threadId,m.title,p.title threadTitle,m.text,s.descriptor from web_messages m left join web_messages p on p.id=m.thread_id left join web_surfaces s on s.message_id=m.id where m.bot=1 and ((m.home=1 and m.read_at is null and m.seen_at is null) or (m.home=0 and m.thread_id is null and m.id>coalesce((select last_read_id from web_reads where thread_id=0),0)) or (m.home=0 and m.thread_id is not null and m.id>coalesce((select last_read_id from web_reads where thread_id=m.thread_id),0))) order by m.id desc limit 1`,
    threads: (limit: number) =>
      sql<WebThreadRow>`select m.id,m.title,m.text,count(r.id) replyCount,max(r.created_at) lastReplyAt from web_messages r join web_messages m on m.id=r.thread_id where m.home=0 group by r.thread_id order by lastReplyAt desc limit ${limit}`,
    getVapid: () =>
      sql<PushVapidRow>`select public_key publicKey, private_key privateKey from push_vapid where id=1`,
    saveVapid: (publicKey: string, privateKey: string) =>
      sql`insert or ignore into push_vapid(id, public_key, private_key) values(1, ${publicKey}, ${privateKey})`,
    listPushSubscriptions: () =>
      sql<PushSubscriptionRow>`select endpoint, p256dh, auth, created_at createdAt from push_subscriptions order by created_at desc`,
    savePushSubscription: (endpoint: string, p256dh: string, auth: string, createdAt: number) =>
      sql`insert into push_subscriptions(endpoint, p256dh, auth, created_at) values(${endpoint}, ${p256dh}, ${auth}, ${createdAt}) on conflict(endpoint) do update set p256dh=excluded.p256dh, auth=excluded.auth, created_at=excluded.created_at`,
    deletePushSubscription: (endpoint: string) =>
      sql`delete from push_subscriptions where endpoint=${endpoint}`,
    getPushInactiveTimeout: () =>
      sql<{
        readonly seconds: number
      }>`select inactive_timeout_seconds seconds from push_settings where id=1`,
    setPushInactiveTimeout: (seconds: number) =>
      sql`insert into push_settings(id, inactive_timeout_seconds) values(1, ${seconds}) on conflict(id) do update set inactive_timeout_seconds=excluded.inactive_timeout_seconds`,
    inbox: (before: number, limit: number) =>
      sql<InboxMessageRow>`select m.id,m.bot,m.title,m.text,m.created_at createdAt,m.read_at readAt,m.seen_at seenAt,s.descriptor,i.names,f.files,(select count(*) from web_messages r where r.quote_id=m.id) replyCount from web_messages m left join web_surfaces s on s.message_id=m.id left join web_images i on i.message_id=m.id left join web_attachments f on f.message_id=m.id where m.home=1 and m.read_at is null and m.id<${before} order by m.id desc limit ${limit}`,
    doneInbox: (before: number, limit: number) =>
      sql<InboxMessageRow>`select m.id,m.bot,m.title,m.text,m.created_at createdAt,m.read_at readAt,m.seen_at seenAt,s.descriptor,i.names,f.files,(select count(*) from web_messages r where r.quote_id=m.id) replyCount from web_messages m left join web_surfaces s on s.message_id=m.id left join web_images i on i.message_id=m.id left join web_attachments f on f.message_id=m.id where m.home=1 and m.read_at is not null and m.id<${before} order by m.id desc limit ${limit}`,
    searchInboxNotify: (query: string, limit: number) =>
      sql<InboxMessageRow>`select m.id,m.bot,m.title,m.text,m.created_at createdAt,m.read_at readAt,m.seen_at seenAt,s.descriptor,i.names,f.files,(select count(*) from web_messages r where r.quote_id=m.id) replyCount from web_messages m left join web_surfaces s on s.message_id=m.id left join web_images i on i.message_id=m.id left join web_attachments f on f.message_id=m.id where m.home=1 and (instr(lower(coalesce(m.title,'')),${query})>0 or instr(lower(m.text),${query})>0) order by m.id desc limit ${limit}`,
    inboxItem: (id: number) =>
      sql<InboxMessageRow>`select m.id,m.bot,m.title,m.text,m.created_at createdAt,m.read_at readAt,m.seen_at seenAt,s.descriptor,i.names,f.files,(select count(*) from web_messages r where r.quote_id=m.id) replyCount from web_messages m left join web_surfaces s on s.message_id=m.id left join web_images i on i.message_id=m.id left join web_attachments f on f.message_id=m.id where m.home=1 and m.id=${id}`,
    unreadInboxCount: () =>
      sql<{
        count: number
      }>`select count(*) count from web_messages where home=1 and read_at is null and seen_at is null`,
    markInboxSeen: (id: number, at: number) =>
      sql`update web_messages set seen_at=${at} where id=${id} and home=1 and seen_at is null`,
    markInboxRead: (id: number, at: number) =>
      sql`update web_messages set read_at=${at}, seen_at=coalesce(seen_at,${at}) where id=${id} and home=1 and read_at is null`,
    reopenInbox: (id: number) =>
      sql`update web_messages set read_at=null where id=${id} and home=1`,
    markAllInboxRead: (at: number) =>
      sql`update web_messages set read_at=${at}, seen_at=coalesce(seen_at,${at}) where home=1 and read_at is null`,
    search: (query: string, limit: number, threadId?: number | null) =>
      threadId === undefined
        ? sql<RawWebMessage>`select id,bot,title,text,created_at,thread_id,home,read_at,quote_id from web_messages where home=0 and instr(lower(text),${query})>0 order by id desc limit ${limit}`
        : threadId === null
          ? sql<RawWebMessage>`select id,bot,title,text,created_at,thread_id,home,read_at,quote_id from web_messages where home=0 and thread_id is null and instr(lower(text),${query})>0 order by id desc limit ${limit}`
          : sql<RawWebMessage>`select id,bot,title,text,created_at,thread_id,home,read_at,quote_id from web_messages where home=0 and (thread_id=${threadId} or id=${threadId}) and instr(lower(text),${query})>0 order by id desc limit ${limit}`,
    message: (id: number) =>
      sql<RawWebMessage>`select id,bot,title,text,created_at,thread_id,home,read_at,quote_id from web_messages where id=${id}`,
  }
})
export class MessengerStore extends Context.Service<
  MessengerStore,
  Effect.Success<typeof repository>
>()('@blob-1/storage/sqlite/messenger/MessengerStore') {}
export const MessengerStoreLive = Layer.effect(MessengerStore, repository)
