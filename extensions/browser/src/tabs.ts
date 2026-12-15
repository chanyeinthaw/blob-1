import { Clock, Effect, Schema } from 'effect'
import { Extension, extensionError } from '@blob-1/extensions/sdk'
import { Page, type Companion, type Notice } from './companion.ts'

const profileName = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/))
const Saved = Schema.Struct({
  profile: profileName,
  profiles: Schema.Array(profileName),
  kept: Schema.Array(Schema.Struct({ url: Schema.String, profile: profileName })),
})
const decodeSaved = Schema.decodeUnknownEffect(Schema.fromJsonString(Saved))
const opened = Schema.decodeUnknownEffect(Schema.Struct({ tab: Schema.String, page: Page }))
const validProfile = Schema.is(profileName)
interface Tab {
  id: string
  profile: string
  owner: string | null
  kept: boolean
  page: typeof Page.Type
  frame?: Extract<Notice, { type: 'frame' }>
  controlUntil?: number
  watcherUntil: number
  control: string | null
}
export const makeTabs = () => {
  const tabs = new Map<string, Tab>()
  const profiles = new Set(['default'])
  let profile = 'default'
  let connection: Companion | undefined
  let status = 'Starting browser…'
  const request = Effect.fn('Browser.call')(function* (args: Schema.JsonObject) {
    if (!connection) return yield* extensionError(status)
    return yield* connection.request(args)
  })
  const list = () =>
    Array.from(tabs.values(), t => ({
      id: t.id,
      profile: t.profile,
      kept: t.kept,
      controlled: !!t.control,
      task: t.owner,
      ...t.page,
    }))
  const save = Effect.gen(function* () {
    const kept = list()
      .filter(t => t.kept)
      .map(t => ({ profile: t.profile, url: t.url }))
    yield* (yield* Extension).kv.set('tabs', { profile, profiles: [...profiles], kept })
  })
  const notice = Effect.fn('Browser.notice')(function* (event: Notice) {
    const t = tabs.get(event.tab)
    if (!t) return
    if (event.type === 'frame') {
      t.frame = event
      return
    }
    if (event.type === 'tabClosed') tabs.delete(t.id)
    else t.page = event.page
    if (t.kept) yield* save.pipe(Effect.catch(Effect.logWarning), Effect.forkDetach)
  })
  const open = Effect.fn('Browser.open')(function* (
    owner: string | null,
    url: string,
    kept: boolean,
    selected = profile,
  ) {
    if (kept && list().filter(t => t.kept).length >= 5)
      return yield* extensionError('Close a kept tab first (maximum five)')
    if (url && !/^https?:\/\//i.test(url) && url !== 'about:blank')
      return yield* extensionError('Use an HTTP or HTTPS URL')
    const result = yield* request({
      op: 'open',
      url: url || null,
      profile: selected,
      owner: owner ?? 'user',
    })
    const { tab, page } = yield* opened(result)
    tabs.set(tab, { id: tab, page, profile: selected, owner, kept, control: null, watcherUntil: 0 })
    return result
  })
  const restore = Effect.fn('Browser.restore')(function* (client: Companion) {
    const raw = yield* (yield* Extension).kv.get('tabs')
    const saved = raw ? yield* decodeSaved(raw) : null
    connection = client
    status = 'Connected'
    if (!saved) return
    profile = saved.profile
    for (const name of saved.profiles) profiles.add(name)
    for (const t of saved.kept)
      yield* open(null, t.url, true, t.profile).pipe(Effect.catch(Effect.logWarning))
  })
  const disconnect = (reason: string) => {
    connection = undefined
    status = reason
    tabs.clear()
  }
  const get = Effect.fn('Browser.tab')(function* (id: string) {
    const tab = tabs.get(id)
    if (!tab) return yield* extensionError('Unknown tab. List open tabs first.')
    return tab
  })
  const keep = Effect.fn('Browser.keep')(function* (t: Tab) {
    if (!t.kept && list().filter(item => item.kept).length >= 5)
      return yield* extensionError('Maximum five kept tabs')
    t.kept = true
    yield* save
  })
  const close = Effect.fn('Browser.close')(function* (t: Tab) {
    yield* request({ op: 'close', tab: t.id })
    tabs.delete(t.id)
    if (t.kept) yield* save
  })
  const end = Effect.fn('Browser.end')(function* (task: string) {
    for (const t of tabs.values()) {
      if (t.owner !== task) continue
      if (t.kept) t.owner = null
      else yield* close(t).pipe(Effect.catch(Effect.logWarning))
    }
  })
  const select = Effect.fn('Browser.selectProfile')(function* (name: string, remove: boolean) {
    if (!validProfile(name))
      return yield* extensionError('Use 1–64 lowercase letters, digits or hyphens')
    if (remove) {
      if (name === 'default' || list().some(t => t.profile === name))
        return yield* extensionError(
          'Close all profile tabs first. The default profile is permanent.',
        )
      yield* request({ op: 'deleteProfile', profile: name })
      profiles.delete(name)
      if (profile === name) profile = 'default'
    } else {
      profiles.add(name)
      profile = name
    }
    yield* save
  })
  const release = Effect.fn('Browser.release')(function* (t: Tab) {
    if (t.control) yield* request({ op: 'releaseInput', tab: t.id })
    t.control = null
  })
  const expire = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    for (const tab of tabs.values()) {
      if (tab.control && (tab.controlUntil ?? 0) <= now)
        yield* release(tab).pipe(Effect.catch(Effect.logWarning))
      if (!tab.watcherUntil || tab.watcherUntil > now) continue
      tab.watcherUntil = 0
      delete tab.frame
      yield* release(tab).pipe(Effect.catch(Effect.logWarning))
      yield* request({ op: 'stopStream', tab: tab.id }).pipe(Effect.catch(Effect.logWarning))
    }
  })
  return {
    request,
    notice,
    restore,
    disconnect,
    open,
    get,
    keep,
    close,
    end,
    select,
    release,
    expire,
    list,
    save,
    status: () => ({
      status,
      connected: !!connection,
      profile,
      profiles: [...profiles],
      tabs: list(),
    }),
  }
}
export type Tabs = ReturnType<typeof makeTabs>
