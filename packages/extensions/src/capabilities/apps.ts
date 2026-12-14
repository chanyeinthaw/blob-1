import { surface } from '@blob-1/messenger/web'
import { Effect, Predicate } from 'effect'
import type { MiniAppSurface, RequestPayload } from '@blob-1/contracts'
import { appKv } from '@blob-1/storage/appKv'
import { changed, problem, ok } from '@blob-1/shared'
import { readExtension } from '../runtime/store.ts'
import { appEntry, appDocument, describeApp, miniApp, readManifest } from './miniApps.ts'
import type { FunctionRouter } from './functions.ts'

const enabled = Effect.fn('MiniApps.enabled')(function* (id: string) {
  const row = yield* readExtension(id)
  if (!row.enabled) return yield* problem('Extension stopped: ' + id)
  return row
})
export const resolveMiniApp = Effect.fn('MiniApps.resolve')(function* (ui: MiniAppSurface) {
  const row = yield* enabled(ui.id)
  return yield* describeApp(ui, row.name)
})
export function miniAppOperations(functions: FunctionRouter) {
  const invoke = Effect.fn('MiniApps.invoke')(function* ({
    id,
    method,
    args,
  }: RequestPayload<'extensions.invoke'>) {
    yield* enabled(id)
    yield* appEntry(id)
    if (method === 'functions.list')
      return functions.list(Predicate.isString(args.extension) ? args.extension : undefined)
    if (method === 'functions.call') return yield* functions.invoke(args, { type: 'app', id })
    return yield* appKv({ ...args, namespace: id, action: method.slice(3) })
  })
  return {
    page: (p: RequestPayload<'extensions.page'>) =>
      enabled(p.id).pipe(Effect.andThen(appDocument(p.id))),
    invoke: invoke,
    reload: Effect.fn('Apps.reload')(function* (p: RequestPayload<'extensions.reload'>) {
      const row = yield* enabled(p.id)
      if (!(yield* miniApp(yield* readManifest(p.id), row.name)))
        return yield* problem('Extension has no Mini App')
      yield* changed('mini-app:' + p.id)
      return ok
    }),
  }
}

export const invokeSurface = Effect.fn('WebChat.invoke')(function* (
  functions: FunctionRouter,
  p: RequestPayload<'chat.invoke'>,
) {
  const { storage } = yield* surface(p.id, false)
  if (p.method === 'query' || p.method === 'mutation')
    return yield* functions.invoke(p.args, { type: 'ui', id: p.id }, p.method)
  return yield* appKv({ ...p.args, namespace: storage, action: p.method.slice(3) })
})
