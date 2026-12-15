import { BunServices } from '@effect/platform-bun'
import { Clock, Effect, Schedule, Schema } from 'effect'
import { Extension, extensionError, fn, serve } from '@blob-1/extensions/sdk'
import { connect } from './companion.ts'
import { makeTabs } from './tabs.ts'
import { browserTool, operate } from './tools.ts'

const tabs = makeTabs()
const browse = browserTool(tabs)
const input = Schema.Struct({
  action: Schema.Literals([
    'status',
    'profile',
    'deleteProfile',
    'open',
    'keep',
    'close',
    'watch',
    'take',
    'release',
    'input',
    'navigate',
    'back',
    'forward',
    'reload',
    'resize',
  ]),
  tab: Schema.optional(Schema.String),
  profile: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  viewer: Schema.NonEmptyString,
  event: Schema.optional(Schema.JsonObject),
  last: Schema.optional(Schema.Int),
  width: Schema.optional(Schema.Int),
  height: Schema.optional(Schema.Int),
})
type Command = typeof input.Type
type Tab = Effect.Success<ReturnType<typeof tabs.get>>
const watch = Effect.fn('Browser.watch')(function* (t: Tab, p: Command) {
  const start = !t.watcherUntil
  t.watcherUntil = (yield* Clock.currentTimeMillis) + 5000
  if (t.control === p.viewer) t.controlUntil = t.watcherUntil
  if (start) yield* tabs.request({ op: 'startStream', tab: t.id, maxWidth: 1920, maxHeight: 1200 })
  const frame = t.frame
  return {
    page: t.page,
    control: t.control === p.viewer,
    frame: frame && frame.frame !== p.last ? frame : null,
  }
})
const control = Effect.fn('Browser.control')(function* (t: Tab, p: Command) {
  if (t.control && t.control !== p.viewer)
    return yield* extensionError('Another viewer has control')
  if (p.action === 'take') {
    t.control = p.viewer
    yield* watch(t, p)
    return true
  }
  if (t.control !== p.viewer) return yield* extensionError('Take control first')
  return yield* inputAction(t, p)
})
const inputAction = Effect.fn('Browser.input')(function* (t: Tab, p: Command) {
  switch (p.action) {
    case 'release':
      yield* tabs.release(t)
      return true
    case 'resize':
      return yield* tabs.request({
        op: 'resize',
        tab: t.id,
        width: p.width ?? 1280,
        height: p.height ?? 800,
      })
    case 'input':
      return yield* tabs.request({ op: 'input', tab: t.id, event: p.event ?? {} })
    case 'back':
    case 'forward':
    case 'reload':
    case 'navigate':
      return yield* operate(tabs, t.id, { action: p.action, url: p.url })
    default:
      return yield* extensionError('Unknown browser control')
  }
})
const panel = fn({
  name: 'panel',
  description: 'Browser Mini App controls',
  kind: 'query',
  input,
  output: Schema.Json,
  handler: Effect.fn('Browser.panel')(function* (p, caller) {
    const { welcome } = yield* Extension
    if (caller.type !== 'app' || caller.id !== welcome.extension_id)
      return yield* extensionError('Use the Browser Mini App')
    switch (p.action) {
      case 'status':
        return tabs.status()
      case 'profile':
      case 'deleteProfile':
        yield* tabs.select(p.profile ?? '', p.action === 'deleteProfile')
        return tabs.status()
      case 'open': {
        const tab = yield* tabs.open(null, p.url ?? '', true)
        yield* tabs.save
        return tab
      }
    }
    return yield* tabAction(p)
  }),
})
const tabAction = Effect.fn('Browser.tabAction')(function* (p: Command) {
  const t = yield* tabs.get(p.tab ?? '')
  if (p.action === 'watch') return yield* watch(t, p)
  if (p.action === 'keep') {
    yield* tabs.keep(t)
    return true
  }
  if (p.action === 'close') {
    yield* tabs.close(t)
    return true
  }
  return yield* control(t, p)
})
const session = Effect.gen(function* () {
  const client = yield* connect(tabs.notice)
  yield* tabs.restore(client)
  const ext = yield* Extension
  yield* ext.tools.register([yield* browse.descriptor])
  yield* Effect.addFinalizer(() => ext.tools.register([]).pipe(Effect.catch(Effect.logError)))
  yield* tabs.expire.pipe(Effect.repeat(Schedule.spaced('1 second')), Effect.forkScoped)
  yield* client.stopped
}).pipe(
  Effect.scoped,
  Effect.match({
    onFailure: e => tabs.disconnect(e.message),
    onSuccess: () => tabs.disconnect('Browser disconnected'),
  }),
)
const run = session.pipe(Effect.repeat(Schedule.spaced('5 seconds')), Effect.asVoid)
void Effect.runPromise(
  serve({
    tools: [browse],
    registerTools: false,
    functions: [panel],
    run,
    onTaskEnd: tabs.end,
  }).pipe(Effect.provide(BunServices.layer)),
)
