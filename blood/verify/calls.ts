/** Every storage function the port covers: how to make arguments for it, and how the TypeScript original runs. */
import { Effect } from 'effect'
import { AutomationStore } from '@blob-1/storage/automation'
import { BackupStore } from '@blob-1/storage/backup'
import { recentConversation } from '@blob-1/storage/conversation'
import { consumeEvent, event, inboxBatch, pendingEvents } from '@blob-1/storage/events'
import { ExtensionStore } from '@blob-1/storage/extensions'
import { ModelStore } from '@blob-1/storage/llm'
import { McpStore } from '@blob-1/storage/mcp'
import { MemoryStore } from '@blob-1/storage/memory'
import { MessengerStore } from '@blob-1/storage/messenger'
import { pinnedStore } from '@blob-1/storage/pinned'
import { SecretStore } from '@blob-1/storage/secrets'
import { SessionStore } from '@blob-1/storage/sessions'
import { general, usage } from '@blob-1/storage'
import { SkillStore } from '@blob-1/storage/skills'
import { WorkspaceStore } from '@blob-1/storage/workspace'
import { SqlClient } from 'effect/sql'

export class Random {
  constructor(private state: number) {}
  next() {
    this.state = (Math.imul(this.state ^ (this.state >>> 15), 0x2c1b3c6d) + 0x9e3779b9) | 0
    let t = Math.imul(this.state ^ (this.state >>> 12), 0x297a2d39)
    t ^= t >>> 15
    return (t >>> 0) / 4294967296
  }
  below(n: number) {
    return Math.floor(this.next() * n)
  }
  pick<T>(items: readonly T[]): T {
    return items[this.below(items.length)] as T
  }
}

const words = ['deploy', 'Hello', 'မင်္ဂလာပါ', '日本語', 'emoji 🎉🎉', "it's", '100%', 'a_b', '"quoted"', '<tag>&', '', 'x'.repeat(260), '🎉'.repeat(120)]
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex')
export const unhex = (v: any): Uint8Array => new Uint8Array(Buffer.from(v.hex, 'hex'))

/** Argument makers over small pools, so calls keep hitting rows that earlier calls wrote. */
export const makers = (r: Random) => {
  const opt = <T>(make: () => T) => () => (r.next() < 0.35 ? null : make())
  const text = () => (r.next() < 0.5 ? r.pick(words) : r.pick(words) + ' ' + r.pick(words))
  const id = () => r.pick(['alpha', 'beta', 'gamma', 'délta', 'eps-1'])
  const num = () => 1 + r.below(40)
  const time = () => 1_797_000_000 + r.below(20) * 3600
  const bit = () => r.below(2)
  const bytes = () => ({ hex: hex(Uint8Array.from({ length: 4 }, () => r.below(3))) })
  const reasoning = () => r.pick(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
  const meta = () =>
    r.pick([
      JSON.stringify({ where: 'web chat', author: { name: 'Chan' } }),
      JSON.stringify({ where: '#home', author: { id: '1' } }),
      JSON.stringify({ where: null }),
      JSON.stringify({ author: { name: 'Bot' } }),
      'not json',
      '[]',
    ])
  const sent = () =>
    r.pick(['send ', 'notify ']) +
    r.pick([
      JSON.stringify({ reply: 'm' + num(), text: text() }),
      JSON.stringify({ to: 'home', text: text() }),
      JSON.stringify({ to: 'd1', text: '', title: text() }),
      JSON.stringify({ reply: 5, text: 'bad' }),
      '{broken',
    ])
  return { opt, text, id, num, time, bit, bytes, reasoning, meta, sent, bool: () => r.next() < 0.5, pick: r.pick.bind(r) }
}
type Makers = ReturnType<typeof makers>

const first = <A, E, R>(self: Effect.Effect<readonly A[], E, R>) => self.pipe(Effect.map(rows => rows[0] ?? null))
const field = (key: string) => <E, R>(self: Effect.Effect<readonly any[], E, R>) =>
  self.pipe(Effect.map(rows => rows[0]?.[key] ?? null))
const some = <A, E, R>(self: Effect.Effect<readonly A[], E, R>) => self.pipe(Effect.map(rows => rows.length > 0))
const col = (key: string) => <E, R>(self: Effect.Effect<readonly any[], E, R>) =>
  self.pipe(Effect.map(rows => rows.map(row => row[key])))
const unit = <A, E, R>(self: Effect.Effect<A, E, R>) => self.pipe(Effect.as(null))
const all = <A, E, R>(self: Effect.Effect<A, E, R>) => self

/** Binds a store's methods: `s('get', field('value'))` calls `store.get(...args)`. */
const on =
  (tag: any) =>
  (method: string, shape: (e: any) => any = unit, pack?: (a: any[]) => any[]) =>
  (...a: any[]) =>
    Effect.gen(function* () {
      const store: any = yield* tag
      const member = store[method]
      return yield* shape(typeof member === 'function' ? member(...(pack ? pack(a) : a)) : member)
    }) as Effect.Effect<any, any, any>
const obj =
  (...keys: string[]) =>
  (a: any[]) => [Object.fromEntries(keys.map((k, i) => [k, a[i]?.hex !== undefined ? unhex(a[i]) : a[i]]))]
const raw = (a: any[]) => a.map(v => (v?.hex !== undefined ? unhex(v) : v))

export interface Call {
  args: (m: Makers) => any[]
  run: (...args: any[]) => Effect.Effect<any, any, any>
  /** Seconds the TypeScript clock should show, when the function reads it. */
  now?: (args: any[]) => number
  /** Rare calls that would empty the data keep a low weight. */
  weight?: number
}

const sec = on(SecretStore)
const aut = on(AutomationStore)
const ext = on(ExtensionStore)
const mod = on(ModelStore)
const mcp = on(McpStore)
const msg = on(MessengerStore)
const mem = on(MemoryStore)
const ses = on(SessionStore)
const ski = on(SkillStore)
const bak = on(BackupStore)
const sql = (run: (s: any) => any) => Effect.flatMap(SqlClient.SqlClient, run) as Effect.Effect<any, any, any>
const sealedColumns = [['providers', 'api_key'], ['secrets', 'value'], ['secret_shares', 'token'], ['mcp_servers', 'env'], ['webhooks', 'token'], ['messenger_tokens', 'token']]
const view = (m: Makers) => ({
  batch: m.bool(),
  parts: [...new Map(Array.from({ length: m.bit() + 2 }, () => ({ l: m.bit(), i: m.num() })).map(p => [p.i * 2 ** p.l, p])).values()],
})

export const calls: Record<string, Call> = {
  'secrets.get': { args: m => [m.id()], run: sec('get', field('value')) },
  'secrets.put': { args: m => [m.id(), m.text(), m.time()], run: sec('put') },
  'secrets.request': { args: m => [m.bytes(), m.id(), m.opt(m.text)(), m.time(), m.time()], run: sec('request', unit, obj('hash', 'name', 'label', 'expires', 'now')) },
  'secrets.share': { args: m => [m.bytes(), m.id(), m.text(), m.id(), m.text(), m.text(), m.time(), m.time()], run: sec('share', unit, obj('hash', 'id', 'token', 'name', 'label', 'value', 'expires', 'now')) },
  'secrets.shareToken': { args: m => [m.id(), m.time()], run: sec('shareToken', field('token')) },
  'secrets.list': { args: () => [], run: sec('list', all) },
  'secrets.remove': { args: m => [m.id()], run: sec('remove') },
  'secrets.inspectLink': { args: m => [m.bool(), m.bytes(), m.time()], run: sec('inspectLink', first, raw) },
  'secrets.consumeLink': { args: m => [m.bool(), m.bytes(), m.time()], run: sec('consumeLink', e => first(e).pipe(Effect.map((row: any) => row && { name: row.name, value: row.value ?? '' })), raw) },
  'secrets.initKey': { args: m => [m.bytes(), m.bytes()], run: sec('initKey', unit, raw) },
  'secrets.sealedRows': { args: m => { const [t, f] = m.pick(sealedColumns); return [f, t] }, run: sec('sealedRows', all) },
  'secrets.replaceSealed': { args: m => [m.pick(['secrets']), 'value', m.text(), m.num()], run: sec('replaceSealed', unit, obj('table', 'field', 'value', 'id')) },
  'secrets.password': { args: () => [], run: sec('password', field('hash')) },
  'secrets.savePassword': { args: m => [m.id()], run: sec('savePassword') },
  'secrets.resetSessions': { args: () => [], run: sec('resetSessions'), weight: 0.2 },
  'secrets.initialized': { args: () => [], run: sec('initialized', some) },
  'secrets.rotateKey': { args: m => [m.bytes(), m.bytes()], run: sec('rotateKey', unit, raw) },
  'secrets.createSession': { args: m => [m.bytes(), m.time(), m.time(), m.id()], run: sec('createSession', some, obj('digest', 'expires', 'now', 'hash')) },
  'secrets.session': { args: m => [m.bytes(), m.time()], run: sec('session', field('renewed'), raw) },
  'secrets.renewSession': { args: m => [m.time(), m.time(), m.bytes()], run: sec('renewSession', unit, raw) },
  'secrets.logout': { args: m => [m.bytes()], run: sec('logout', unit, raw) },

  'automation.pendingChannels': { args: () => [], run: aut('pendingChannels', all) },
  'automation.pendingMessages': { args: m => [m.id(), m.id()], run: aut('pendingMessages', e => all(e).pipe(Effect.map((rows: any) => rows.map((r: any) => ({ rowid: r.rowid, date: r.date, location: r.location, url: r.url, text: r.text, author: r.author, message_id: r.message_id }))))) },
  'automation.saveBatch': { args: m => [m.id(), m.id(), m.text(), m.text(), m.num(), m.text(), m.text(), m.text(), m.text(), m.time()], run: aut('saveBatch', field('id'), obj('messenger', 'channel', 'location', 'url', 'count', 'firstDate', 'lastDate', 'summary', 'data', 'now')) },
  'automation.clearBatch': { args: m => [m.id(), m.id(), m.num()], run: aut('clearBatch') },
  'automation.advance': { args: m => [m.time(), 's' + m.num(), m.time()], run: aut('advance', some) },
  'automation.finish': { args: m => ['s' + m.num(), m.time()], run: aut('finish', some) },
  'automation.expire': { args: m => [m.time()], run: aut('expire'), weight: 0.2 },
  'automation.schedules': { args: () => [], run: aut('schedules', all) },
  'automation.checkin': { args: () => [], run: aut('checkin', first) },
  'automation.watches': { args: () => [], run: aut('watches', all) },
  'automation.schedule': { args: m => (m.pick([0, 1, 2]) === 0 ? [m.text(), null, null, 'UTC', m.time()] : m.bool() ? [m.text(), '2026-12-25T09:00', null, 'Asia/Tokyo', m.time()] : [m.text(), null, '0 9 * * *', 'UTC', m.time()]), run: aut('schedule', unit, obj('text', 'at', 'cron', 'zone', 'due')) },
  'automation.unschedule': { args: m => ['s' + m.num()], run: aut('unschedule') },
  'automation.watch': { args: m => [m.text(), m.opt(m.time)()], run: aut('watch') },
  'automation.unwatch': { args: m => ['w' + m.num()], run: aut('unwatch') },
  'automation.setCheckin': { args: m => [1800, 'mon,tue', 6, 24, m.bit()], run: aut('setCheckin', unit, obj('every', 'days', 'startHour', 'endHour', 'enabled')) },
  'automation.clearCheckin': { args: () => [], run: aut('clearCheckin'), weight: 0.2 },

  'extensions.httpEnabled': { args: m => [m.id()], run: ext('httpEnabled', some) },
  'extensions.secretExists': { args: m => [m.id()], run: ext('secretExists', some) },
  'extensions.entries': { args: m => [m.id(), m.pick(['', 'a', 'al', 'dé'])], run: ext('entries', all) },
  'extensions.get': { args: m => [m.id(), m.id()], run: ext('get', field('value')) },
  'extensions.deleteKey': { args: m => [m.id(), m.id()], run: ext('deleteKey', some) },
  'extensions.set': { args: m => [m.id(), m.id(), m.text(), m.time()], run: ext('set', unit, obj('id', 'key', 'value', 'now')) },
  'extensions.pushInbox': { args: m => [m.id(), m.id(), m.text(), 'msg' + m.num(), m.text(), m.text(), m.text()], run: ext('pushInbox', all, obj('messenger', 'channel', 'location', 'token', 'author', 'date', 'text')), weight: 3 },
  'extensions.allowedSecrets': { args: m => [m.id()], run: ext('allowedSecrets', field('allowed_secrets')) },
  'extensions.setHttp': { args: m => [m.bit(), m.id()], run: ext('setHttp') },
  'extensions.enable': { args: m => [m.id()], run: ext('enable') },
  'extensions.disable': { args: m => [m.id()], run: ext('disable') },
  'extensions.list': { args: () => [], run: ext('list', e => all(e).pipe(Effect.map((rows: any) => rows.map(extensionRow)))) },
  'extensions.remove': { args: m => [m.id()], run: ext('remove'), weight: 0.3 },
  'extensions.setSecrets': { args: m => ['["A"]', m.id()], run: ext('setSecrets') },
  'extensions.startup': { args: () => [], run: ext('startup', col('id')) },
  'extensions.byId': { args: m => [m.id()], run: ext('byId', e => first(e).pipe(Effect.map((r: any) => r && extensionRow(r)))) },
  'extensions.rotate': { args: m => [m.bytes(), m.id()], run: ext('rotate', some, raw) },
  'extensions.insert': { args: m => [m.id(), m.text(), m.pick(['local', 'remote', 'thread', 'ui']), m.opt(m.text)(), '[]', m.opt(m.text)(), m.opt(m.bytes)(), m.bit(), m.bit(), '[]', m.bit(), m.time()], run: ext('insert', unit, obj('id', 'name', 'kind', 'command', 'args', 'cwd', 'token', 'autoRestart', 'http', 'secrets', 'enabled', 'now')) },
  'extensions.insertBuiltin': { args: m => [m.id(), m.text(), 'thread', m.id(), m.time()], run: ext('insertBuiltin', unit, obj('id', 'name', 'kind', 'hash', 'now')) },
  'extensions.updateBuiltin': { args: m => [m.id(), m.text(), 'thread', m.id()], run: ext('updateBuiltin', unit, obj('id', 'name', 'kind', 'hash')) },
  'extensions.seen': { args: m => [m.time(), m.id()], run: ext('seen') },
  'extensions.byToken': { args: m => [m.bytes()], run: ext('byToken', e => first(e).pipe(Effect.map((r: any) => r && extensionRow(r))), raw) },

  'models.recordUsage': { args: m => [m.time(), m.pick(['chat', 'task', 'utility', 'compaction']), m.id(), m.id(), m.num(), m.num(), m.num()], run: mod('recordUsage', unit, obj('now', 'kind', 'provider', 'model', 'input', 'cached', 'output')), weight: 2 },
  'models.providers': { args: () => [], run: mod('providers', all) },
  'models.removeStale': { args: m => [m.id(), JSON.stringify([m.id(), m.id(), m.id()])], run: mod('removeStale') },
  'models.putModel': { args: m => [m.id(), m.id(), m.opt(m.num)()], run: mod('putModel'), weight: 3 },
  'models.removeProvider': { args: m => [m.id()], run: mod('removeProvider'), weight: 0.2 },
  'models.slots': { args: () => [], run: mod('slots', e => first(e).pipe(Effect.map((r: any) => { if (!r) return r; const { bot_id: _, ...rest } = r; return rest }))) },
  'models.catalog': { args: () => [], run: mod('catalog', all) },
  'models.ensureSlots': { args: () => [], run: mod('ensureSlots') },
  'models.listProviders': { args: () => [], run: mod('listProviders', all) },
  'models.putProvider': { args: m => [m.id(), m.pick(['openai-responses', 'openai-completions', 'opencode-go', 'decision', 'bad']), 'http://' + m.id(), m.opt(m.text)()], run: mod('putProvider', unit, obj('id', 'api', 'url', 'secret')), weight: 2 },
  'models.setApi': { args: m => [m.pick(['openai-responses', 'decision', 'nope']), m.id()], run: mod('setApi') },
  'models.setKey': { args: m => [m.text(), m.id()], run: mod('setKey') },
  'models.clearKey': { args: m => [m.id()], run: mod('clearKey') },
  'models.setLimit': { args: m => [m.pick([null, 0, 5, 9]), m.id(), m.id()], run: mod('setLimit') },
  'models.enable': { args: m => [m.id(), m.id()], run: mod('enable') },
  'models.disable': { args: m => [m.id(), m.id()], run: mod('disable') },
  'models.enableImages': { args: m => [m.id(), m.id()], run: mod('enableImages') },
  'models.disableImages': { args: m => [m.id(), m.id()], run: mod('disableImages') },
  'models.acceptsImages': { args: m => [m.id(), m.id()], run: msg('acceptsImages', some) },
  'models.setSlot': { args: m => (m.bool() ? [m.pick(['default', 'compaction', 'utility', 'decision']), m.id(), m.id(), m.opt(m.reasoning)()] : [m.pick(['default', 'compaction', 'utility', 'decision']), null, null, null]), run: mod('setSlot', unit, obj('name', 'provider', 'model', 'reasoning')) },

  'mcp.list': { args: () => [], run: mcp('list', all) },
  'mcp.insert': { args: m => (m.bool() ? [m.id(), 'stdio', m.text(), '[]', '{}', null, '{}', m.bit()] : [m.id(), 'http', null, '[]', '{}', m.opt(() => 'https://' + m.id())(), '{}', m.bit()]), run: mcp('insert', unit, obj('id', 'transport', 'command', 'args', 'env', 'url', 'headers', 'enabled')) },
  'mcp.setEnabled': { args: m => [m.bit(), m.id()], run: mcp('setEnabled') },
  'mcp.remove': { args: m => [m.id()], run: mcp('remove'), weight: 0.3 },
  'mcp.clearToken': { args: m => [m.id()], run: mcp('clearToken') },
  'mcp.serverUrl': { args: m => [m.id()], run: mcp('serverUrl', field('url')) },
  'mcp.start': { args: m => [m.id(), m.id(), m.text(), m.time()], run: mcp('start', unit, obj('state', 'id', 'sealed', 'now')) },
  'mcp.token': { args: m => [m.id()], run: mcp('token', field('credentials')) },
  'mcp.saveToken': { args: m => [m.id(), m.text(), m.text()], run: mcp('saveToken') },
  'mcp.consume': { args: m => [m.opt(m.id)(), m.time()], run: mcp('consume', first) },
  'mcp.registration': { args: m => [m.id()], run: mcp('registration', first) },

  'messenger.forgetInbox': { args: m => [m.id(), ['msg' + m.num(), 'msg' + m.num()]], run: msg('forgetInbox') },
  'messenger.destination': { args: m => [m.id(), m.id(), m.pick(['', 't1']), m.bit()], run: msg('destination', field('id'), obj('messenger', 'channel', 'thread', 'dm')) },
  'messenger.resolve': { args: m => [m.num()], run: msg('resolve', first) },
  'messenger.saveMessage': { args: m => [m.bit(), m.text(), m.time(), m.bit(), m.opt(m.num)(), m.opt(m.text)(), m.opt(m.num)()], run: msg('saveMessage', field('id')), weight: 8 },
  'messenger.setTitle': { args: m => [m.num(), m.text()], run: msg('setTitle') },
  'messenger.attachImages': { args: m => [m.num(), '["a.png"]'], run: msg('attachImages') },
  'messenger.attachFiles': { args: m => [m.num(), '[{"name":"x"}]'], run: msg('attachFiles') },
  'messenger.chatMessage': { args: m => [m.num()], run: msg('chatMessage', first) },
  'messenger.history': { args: m => [m.num() * 3, m.num()], run: msg('history', all) },
  'messenger.threadHistory': { args: m => [m.num(), m.num() * 3, m.num()], run: msg('threadHistory', all) },
  'messenger.threadReplyCount': { args: m => [m.num()], run: msg('threadReplyCount', field('count')) },
  'messenger.threadMaxId': { args: m => [m.num()], run: msg('threadMaxId', field('id')) },
  'messenger.readCursor': { args: m => [m.num()], run: msg('readCursor', first) },
  'messenger.markChatRead': { args: m => [m.pick([0, m.num()]), m.num() * 2], run: msg('markChatRead') },
  'messenger.dismissThread': { args: m => [m.num(), m.num() * 2], run: msg('dismissThread') },
  'messenger.unreadMainChatCount': { args: () => [], run: msg('unreadMainChatCount', field('count')) },
  'messenger.inboxThreads': { args: () => [], run: msg('inboxThreads', all) },
  'messenger.doneThreads': { args: () => [], run: msg('doneThreads', all) },
  'messenger.searchInboxThreads': { args: m => [m.pick(['deploy', 'hello', '日本', 'zzz', '%']), m.num()], run: msg('searchInboxThreads', all) },
  'messenger.unreadThreadCount': { args: () => [], run: msg('unreadThreadCount', field('count')) },
  'messenger.unreadThreadById': { args: m => [m.num()], run: msg('unreadThreadById', first) },
  'messenger.reopenThread': { args: m => [m.num()], run: msg('reopenThread') },
  'messenger.dismissAllThreads': { args: () => [], run: msg('dismissAllThreads'), weight: 0.2 },
  'messenger.latestBotNotification': { args: () => [], run: msg('latestBotNotification', first) },
  'messenger.threads': { args: m => [m.num()], run: msg('threads', all) },
  'messenger.getVapid': { args: () => [], run: msg('getVapid', first) },
  'messenger.saveVapid': { args: m => [m.id(), m.id()], run: msg('saveVapid') },
  'messenger.listPushSubscriptions': { args: () => [], run: msg('listPushSubscriptions', all) },
  'messenger.savePushSubscription': { args: m => [m.id(), m.id(), m.id(), m.time()], run: msg('savePushSubscription') },
  'messenger.deletePushSubscription': { args: m => [m.id()], run: msg('deletePushSubscription') },
  'messenger.getPushInactiveTimeout': { args: () => [], run: msg('getPushInactiveTimeout', field('seconds')) },
  'messenger.setPushInactiveTimeout': { args: m => [m.num()], run: msg('setPushInactiveTimeout') },
  'messenger.inbox': { args: m => [m.num() * 3, m.num()], run: msg('inbox', all) },
  'messenger.doneInbox': { args: m => [m.num() * 3, m.num()], run: msg('doneInbox', all) },
  'messenger.searchInboxNotify': { args: m => [m.pick(['deploy', 'hello', '日本', 'zzz']), m.num()], run: msg('searchInboxNotify', all) },
  'messenger.inboxItem': { args: m => [m.num()], run: msg('inboxItem', first) },
  'messenger.unreadInboxCount': { args: () => [], run: msg('unreadInboxCount', field('count')) },
  'messenger.markInboxSeen': { args: m => [m.num(), m.time()], run: msg('markInboxSeen') },
  'messenger.markInboxRead': { args: m => [m.num(), m.time()], run: msg('markInboxRead') },
  'messenger.reopenInbox': { args: m => [m.num()], run: msg('reopenInbox') },
  'messenger.markAllInboxRead': { args: m => [m.time()], run: msg('markAllInboxRead'), weight: 0.2 },
  'messenger.searchAll': { args: m => [m.pick(['deploy', 'hello', '日本']), m.num()], run: msg('search', all) },
  'messenger.searchMain': { args: m => [m.pick(['deploy', 'hello', '日本']), m.num()], run: msg('search', all, a => [...a, null]) },
  'messenger.searchThread': { args: m => [m.pick(['deploy', 'hello', '日本']), m.num(), m.num()], run: msg('search', all) },
  'messenger.message': { args: m => [m.num()], run: msg('message', first) },

  'memory.load': { args: m => [m.pick(['chat', 'seen'])], run: mem('load', all) },
  'memory.persist': { args: m => [m.pick(['chat', 'seen']), view(m), view(m)], run: mem('persist') },
  'memory.count': { args: () => [], run: mem('count', all) },
  'memory.nodes': { args: () => [], run: mem('nodes', all) },
  'memory.message': { args: m => [m.num()], run: mem('message', e => all(e).pipe(Effect.map((r: any) => r ?? null))) },
  'memory.cursor': { args: m => [m.num()], run: mem('cursor', e => all(e).pipe(Effect.map((r: any) => r ?? null))) },
  'memory.advanceCursor': { args: m => [m.num(), m.id()], run: mem('advanceCursor') },
  'memory.insertNode': { args: m => [m.bit(), m.num(), m.text(), m.num()], run: mem('insertNode', unit, ([l, i, text, size]) => [{ l, i }, text, size]) },
  'memory.insertMessage': { args: m => { const kind = m.pick(['user', 'tool', 'echo', 'work', 'nope']); return [m.num(), kind, kind === 'tool' ? m.sent() : m.text(), m.num(), '2026-12-23T00:00:00Z', kind === 'user' ? m.opt(m.meta)() : null, 0] }, run: mem('insertMessage', unit, obj('i', 'kind', 'text', 'size', 'date', 'meta', 'more')), weight: 5 },

  'sessions.create': { args: m => [m.id(), m.id(), m.id(), 'low', m.text()], run: ses('create', unit, ([name, provider, model, reasoning, content]) => [{ name, choice: { provider, model, reasoning } }, content]) },
  'sessions.history': { args: m => [m.id()], run: ses('history', e => all(e).pipe(Effect.map((rows: any) => rows.map((r: any) => ({ role: r.role, content: r.content, tool_name: r.tool_name, tool_call_id: r.tool_call_id, details: r.details, images: r.images.map((i: any) => i.mime + ':' + hex(i.data)), position: r.position }))))) },
  'sessions.appendEntry': { args: m => { const tool = m.bool(); const summary = !tool && m.bool(); return [m.id(), tool ? 'tool_call' : summary ? 'summary' : 'user', m.text(), tool ? 'bash' : null, tool ? 'c1' : null, summary ? { first_kept: m.num(), read_files: ['a'], modified_files: [] } : null, m.bool() ? [{ mime: 'image/png', data: m.bytes() }] : []] }, run: ses('appendEntry', unit, ([name, role, content, tool_name, tool_call_id, details, images]) => [name, { role, content, tool_name, tool_call_id, details, images: images.map((i: any) => ({ mime: i.mime, data: unhex(i.data) })) }]), weight: 3 },
  'sessions.transcript': { args: m => [m.id()], run: ses('transcript', all) },
  'sessions.choices': { args: () => [], run: ses('choices', all) },
  'sessions.choice': { args: m => [m.id()], run: ses('choice', e => all(e).pipe(Effect.map((r: any) => r ?? null))) },
  'sessions.usage': { args: m => [m.id()], run: ses('usage', e => all(e).pipe(Effect.map((r: any) => r ?? null))) },
  'sessions.saveUsage': { args: m => [m.id(), m.num(), m.num()], run: ses('saveUsage') },
  'sessions.resetUsage': { args: m => [m.id()], run: ses('resetUsage') },

  'skills.save': { args: m => [m.pick(['alpha', 'canvas-ui', 'beta', 'extension-dev']), m.pick(['Launch extension Mini Apps and send interactive windows now', 'Mine']), m.id()], run: ski('save') },
  'skills.file': { args: m => [m.pick(['alpha', 'beta', 'none']), m.id(), 420, m.bytes()], run: ski('file', unit, obj('name', 'path', 'mode', 'content')) },
  'skills.files': { args: m => [m.pick(['alpha', 'beta'])], run: ski('files', e => all(e).pipe(Effect.map((rows: any) => rows.map((a: any) => a.path + ':' + a.mode + ':' + hex(a.content))))) },
  'skills.removeRetired': { args: () => ['canvas-ui', 'Launch extension Mini Apps and send interactive windows'], run: () => ski('removeOldCanvas', some)() },
  'skills.managed': { args: () => [], run: ski('managed', col('name')) },
  'skills.modes': { args: () => [], run: ski('modes', all) },
  'skills.list': { args: () => [], run: ski('list', all) },
  'skills.remove': { args: m => [m.pick(['alpha', 'beta'])], run: ski('remove'), weight: 0.3 },
  'skills.clearMode': { args: m => [m.id()], run: ski('clearMode') },
  'skills.setMode': { args: m => [m.id(), m.pick(['chat', 'task', 'off', 'both'])], run: ski('setMode') },

  'backup.status': { args: () => [], run: bak('status', first) },
  'backup.save': { args: m => [m.bit(), 'https://s3', 'auto', m.id(), '', m.id(), m.text(), m.bit(), m.pick([60, 3600, 86400]), m.num()], run: bak('save', unit, obj('enabled', 'endpoint', 'region', 'bucket', 'prefix', 'accessKey', 'secret', 'pathStyle', 'every', 'keep')) },
  'backup.complete': { args: m => [m.time(), m.id(), m.num(), m.opt(m.text)()], run: bak('complete', unit, obj('now', 'key', 'size', 'error')) },
  'backup.fail': { args: m => [m.text()], run: bak('fail') },
  'backup.disable': { args: () => [], run: bak('disable') },
  'backup.builtinExtensionIds': { args: () => [], run: bak('builtinExtensionIds', col('id')) },
  'backup.isValid': { args: () => [], run: () => sql(s => s`pragma integrity_check`.pipe(Effect.map((r: any) => r[0].integrity_check === 'ok'))), weight: 0.2 },

  'events.add': { args: m => [m.id(), m.id(), m.text(), m.opt(m.id)(), m.time()], run: (source, name, payload, reply) => event(source, name, payload, reply).pipe(Effect.map((r: any) => r.event_id)), now: a => a[4] },
  'events.pending': { args: m => [m.num()], run: id => pendingEvents(id).pipe(Effect.map(rows => rows.map((r: any) => ({ id: r.id, source: r.source, name: r.name, payload: r.payload, for_token: r.for_token })))) },
  'events.consume': { args: m => [m.num()], run: id => unit(consumeEvent(id)) },
  'events.inboxBatch': { args: m => [String(m.num())], run: id => inboxBatch(id) },
  'events.pin': { args: m => [m.text(), m.opt(m.time)()], run: (text, until) => Effect.flatMap(pinnedStore, p => first(p.add(text, until))) },
  'events.unpin': { args: m => [[m.num(), m.num()]], run: ids => Effect.flatMap(pinnedStore, p => col('id')(p.remove(ids))) },
  'events.pins': { args: m => [m.time()], run: () => Effect.flatMap(pinnedStore, p => p.active), now: a => a[0], weight: 0.4 },
  'events.attachSurface': { args: m => [m.num(), m.text(), m.opt(m.text)()], run: on(WorkspaceStore)('attachSurface') },

  'settings.general': { args: () => [], run: () => general },
  'settings.setInstructions': { args: m => [m.text()], run: text => sql(s => unit(s`insert or replace into instructions values(1,${text})`)) },
  'settings.resetInstructions': { args: () => [], run: () => sql(s => unit(s`delete from instructions`)) },
  'settings.setAutoRespond': { args: m => [m.bool()], run: v => sql(s => unit(s`update settings set auto_respond=${Number(v)}`)) },
  'settings.setTimezone': { args: m => [m.pick(['UTC', 'Asia/Tokyo'])], run: v => sql(s => unit(s`insert or replace into clock values(1,${v})`)) },
  'settings.usage': { args: m => [m.pick([0, 1, 7, 400]), m.time() + 3600], run: days => usage(days), now: a => a[1] },
  'settings.conversation': { args: m => [m.num()], run: n => recentConversation(n) },
}

function extensionRow(r: any) {
  const { token_hash: _, ...rest } = r
  return rest
}
