import { invokeSurface, miniAppOperations, surfaceContent } from '@blob-1/workspace'
import {
  markAllInboxRead,
  markChatRead,
  markInboxRead,
  reopenInboxItem,
  webHistory,
  webInbox,
  webInboxItem,
  webThread,
  webUnreadSummary,
} from '@blob-1/messenger/web'
import {
  setWebPushInactiveTimeout,
  subscribeWebPush,
  testWebPush,
  unsubscribeWebPush,
  webPushStatus,
} from '@blob-1/messenger/push'
import { receiveWebMessage, MessengerRegistry } from '@blob-1/messenger'
import { rpc } from './http/rpc.ts'
import { chat } from '@blob-1/harness'
import { Actions, problem } from '@blob-1/shared'
import { Memory, openMemory } from '@blob-1/memory'
import { Extensions, extensions } from '@blob-1/extensions'
import { cloneExtension, seedBuiltins } from '@blob-1/extensions/distribution'
import { Mcp, mcp } from '@blob-1/mcp'
import { builtinsPath, coreFile } from './assets.ts'
import { backups } from '@blob-1/backup'
import { Effect, Schema } from 'effect'
import { json } from '@blob-1/shared/encoding'
import { seed, skillOperations } from '@blob-1/skills'
import { preferences } from '@blob-1/storage/preferences'
import { scheduleOperations } from '@blob-1/automation/schedule'
import { modelOperations } from '@blob-1/llm/models'
import { secretOperations } from '@blob-1/secrets'

export const runtime = Effect.gen(function* () {
  const builtins = yield* builtinsPath
  yield* seed({
    workspace: yield* coreFile('workspace'),
    skill: yield* coreFile('skill'),
    protocol: yield* coreFile('protocol'),
  })
  yield* seedBuiltins(builtins)
  const extension = yield* extensions
  const servers = yield* mcp
  const memory = yield* openMemory
  const skills = yield* skillOperations
  const settings = yield* preferences
  const automation = yield* scheduleOperations
  const secrets = yield* secretOperations
  const models = yield* modelOperations
  const backup = yield* backups
  const apps = miniAppOperations(extension.functions)
  const actions = [
    rpc('extensions.page', apps.page),
    rpc('extensions.invoke', apps.invoke),
    rpc('extensions.reload', apps.reload),
    rpc('extensions.list', extension.operations.list),
    rpc('extensions.register', extension.operations.register),
    rpc('extensions.start', extension.operations.start),
    rpc('extensions.stop', extension.operations.stop),
    rpc('extensions.restart', extension.operations.restart),
    rpc('extensions.logs', extension.operations.logs),
    rpc('extensions.remove', extension.operations.remove),
    rpc('extensions.setSecrets', extension.operations.setSecrets),
    rpc('extensions.setHttp', extension.operations.setHttp),
    rpc('extensions.rotateToken', extension.operations.rotateToken),
    rpc('extensions.clone', p => cloneExtension(builtins, p)),
    rpc('general.get', settings.generalGet),
    rpc('general.setInstructions', settings.generalSetInstructions),
    rpc('general.resetInstructions', settings.generalResetInstructions),
    rpc('general.setAutoRespond', settings.generalSetAutoRespond),
    rpc('general.setTimezone', settings.generalSetTimezone),
    rpc('usage.get', settings.usageGet),
    rpc('schedules.get', automation.schedulesGet),
    rpc('schedules.add', automation.schedulesAdd),
    rpc('schedules.occurrences', automation.schedulesOccurrences),
    rpc('schedules.remove', automation.schedulesRemove),
    rpc('watches.add', automation.watchesAdd),
    rpc('watches.remove', automation.watchesRemove),
    rpc('checkin.set', automation.checkinSet),
    rpc('checkin.clear', automation.checkinClear),
    rpc('skills.list', skills.list),
    rpc('skills.read', skills.read),
    rpc('skills.adopt', skills.adopt),
    rpc('skills.remove', skills.remove),
    rpc('skills.setMode', skills.setMode),
    rpc('skills.githubPreview', skills.githubPreview),
    rpc('skills.githubImport', skills.githubImport),
  ] as const
  const routes = [
    ...actions,
    rpc('backups.get', backup.get),
    rpc('backups.set', backup.set),
    rpc('backups.disable', backup.disable),
    rpc('backups.run', backup.run),
    rpc('backups.list', backup.list),
    rpc('mcp.list', servers.operations.list),
    rpc('mcp.add', servers.operations.add),
    rpc('mcp.setEnabled', servers.operations.setEnabled),
    rpc('mcp.reconnect', servers.operations.reconnect),
    rpc('mcp.remove', servers.operations.remove),
    rpc('mcp.logout', servers.operations.logout),
    rpc('providers.list', models.providersList),
    rpc('providers.add', models.providersAdd),
    rpc('providers.setApi', models.providersSetApi),
    rpc('providers.setKey', models.providersSetKey),
    rpc('providers.clearKey', models.providersClearKey),
    rpc('providers.remove', models.providersRemove),
    rpc('providers.refresh', models.providersRefresh),
    rpc('models.get', models.modelsGet),
    rpc('models.setMain', models.modelsSetMain),
    rpc('models.setUtility', models.modelsSetUtility),
    rpc('models.setDecision', models.modelsSetDecision),
    rpc('models.setCompaction', models.modelsSetCompaction),
    rpc('models.setLimit', models.modelsSetLimit),
    rpc('models.setEnabled', models.modelsSetEnabled),
    rpc('models.setImages', models.modelsSetImages),
    rpc('secrets.list', secrets.secretsList),
    rpc('secrets.set', secrets.secretsSet),
    rpc('secrets.remove', secrets.secretsRemove),
    rpc('secrets.requestLink', secrets.secretsRequestLink),
    rpc('security.setPassword', secrets.securitySetPassword),
    rpc('security.rekey', secrets.securityRekey),
  ] as const
  const action = Effect.fn('action')(function* (name: string, args: Schema.JsonObject) {
    const match = actions.find(([key]) => key === name)
    if (!match) return yield* problem('Unsupported action ' + name)
    const result = yield* match[1](args)
    return yield* json(result)
  })
  yield* extension.startup
  const services = yield* Effect.context<Effect.Services<ReturnType<typeof action>>>()
  const run = (name: string, args: Schema.JsonObject) =>
    action(name, args).pipe(
      Effect.provideContext(services),
      Effect.mapError(e => problem(e.message)),
    )
  const conversation = yield* chat().pipe(
    Effect.provideService(Memory, memory),
    Effect.provideService(MessengerRegistry, extension.registry),
    Effect.provideService(Extensions, extension),
    Effect.provideService(Mcp, servers),
    Effect.provideService(Actions, run),
  )
  return {
    extension,
    servers,
    routes: [
      ...routes,
      rpc('chat.invoke', p => invokeSurface(extension.functions, p)),
      rpc('chat.surface', p => surfaceContent(p.id)),
      rpc('chat.history', p =>
        Effect.gen(function* () {
          return { ...(yield* webHistory(p.before, p.limit)), ...(yield* conversation.status) }
        }),
      ),
      rpc('chat.thread', p =>
        Effect.gen(function* () {
          return {
            ...(yield* webThread(p.threadId, p.before, p.limit)),
            ...(yield* conversation.status),
          }
        }),
      ),
      rpc('chat.send', p => receiveWebMessage(extension.registry.inbox, p)),
      rpc('chat.markRead', p => markChatRead(p.threadId, p.upToId, p.dismiss)),
      rpc('chat.unread', () => webUnreadSummary()),
      rpc('inbox.list', p => webInbox(p.before, p.limit, p.status, p.query)),
      rpc('inbox.get', p => webInboxItem(p.id)),
      rpc('inbox.read', p => markInboxRead(p.id)),
      rpc('inbox.reopen', p => reopenInboxItem(p.id)),
      rpc('inbox.readAll', () => markAllInboxRead()),
      rpc('push.status', () => webPushStatus()),
      rpc('push.subscribe', p => subscribeWebPush(p)),
      rpc('push.unsubscribe', p => unsubscribeWebPush(p.endpoint)),
      rpc('push.test', () => testWebPush()),
      rpc('push.setInactiveTimeout', p => setWebPushInactiveTimeout(p.seconds)),
    ] as const,
  }
})
