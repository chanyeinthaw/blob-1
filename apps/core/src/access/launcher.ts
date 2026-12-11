import { BunHttpClient, BunHttpServer } from '@effect/platform-bun'
import { Clock, Console, Effect, FileSystem, Layer, Option, Ref, Schema } from 'effect'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'

import { AppKey } from '../store/crypto.ts'
import { openDatabase } from '../store/openDatabase.ts'
import { backupDatabase, removeBackup, restoreDatabase } from '../update/dbSnapshot.ts'
import {
  installedVersion,
  launcherSocketPath,
  loadState,
  saveState,
  versionBinary,
  type ServiceState,
  type UpdateRecord,
} from '../update/layout.ts'
import {
  cleanupStaging,
  probeVersion,
  pruneVersions,
  repointLaunchers,
} from '../update/releases.ts'
import { parseLauncherRequest, type LauncherReply } from '../update/socket.ts'
import { tryParseVersion, upgradeAllowed } from '../update/version.ts'
import { VERSION } from '../version.ts'
import { sessionRoutes } from '../web/sessionRoutes.ts'
import { proxyHttp, proxyWebSocketRoute } from '../web/proxy.ts'
import { publicUrlText } from '../web/publicUrl.ts'
import { Access, accessLayer, sessionCookie, WebPassword } from './Access.ts'
import { encodeKeyFrame } from './keyFrame.ts'
import { redirect, setupPage, signInPage, unlockPage } from './pages.ts'
import { createRateLimiter } from './rateLimit.ts'
import { databasePath, serveSocketPath } from './paths.ts'

const UNLOCK_LIMIT = 5
const UNLOCK_WINDOW_MS = 60_000
const SIGNIN_LIMIT = 10
const SIGNIN_WINDOW_MS = 60_000
const TRIAL_READY_TIMEOUT_MS = 60_000
const STOP_TIMEOUT_MS = 10_000

export interface LauncherOptions {
  readonly dataDir: string
  readonly hostname: string
  readonly port: number
  readonly distDir: string
  readonly skillsDir: string
  readonly publicUrl: URL | undefined
  readonly entrypoint: string | undefined
}

type AppKeyValue = AppKey
type ServeProcess = Bun.Subprocess<'pipe', 'inherit', 'inherit'>

class LauncherError extends Schema.TaggedError<LauncherError, { readonly brand: unique symbol }>()(
  'LauncherError',
  {
    message: Schema.String,
  },
) {}

const launcherError = (message: string) => new LauncherError({ message })

const decodeAppKey = Schema.decodeUnknownEffect(AppKey)
const decodePassword = Schema.decodeUnknownEffect(WebPassword)

const formField = (form: URLSearchParams, name: string) => form.get(name) ?? undefined

const web = (response: Response) => HttpServerResponse.fromWeb(response)

const empty = (status: number) => HttpServerResponse.empty({ status })

const redirectWithCookie = (location: string, token: string, secure: boolean) =>
  HttpServerResponse.empty({
    status: 303,
    headers: { location, 'set-cookie': sessionCookie(token, secure) },
  })

const storedPublicUrl = (stored: string | undefined) => {
  if (stored === undefined) return undefined
  try {
    return new URL(stored)
  } catch {
    return undefined
  }
}

const lockPid = Effect.fn('lockPid')(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs.readFileString(path).pipe(
    Effect.map(content => content.trim()),
    Effect.orElseSucceed(() => ''),
  )
  const pid = Number(text)
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined
  return yield* Effect.try({
    try: () => {
      process.kill(pid, 0)
      return pid
    },
    catch: () => launcherError(`failed to inspect pid ${pid}`),
  }).pipe(Effect.orElseSucceed(() => undefined))
})

const acquireDataDirLock = (dataDir: string) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = `${dataDir}/.lock`
      const pid = yield* lockPid(path)
      if (pid !== undefined) {
        return yield* launcherError(`data dir is locked by live pid ${pid}`)
      }
      yield* fs
        .writeFileString(path, `${process.pid}\n`, { mode: 0o600 })
        .pipe(Effect.mapError(() => launcherError(`failed to write ${path}`)))
    }),
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        yield* fs.remove(`${dataDir}/.lock`, { force: true }).pipe(Effect.ignore)
      }),
  )

const launcherLayer = (options: LauncherOptions) => {
  const socketPath = serveSocketPath(options.dataDir)
  const managed = options.entrypoint === undefined
  const accessServices = accessLayer.pipe(
    Layer.provide(openDatabase(databasePath(options.dataDir))),
  )
  const requestServices = Layer.mergeAll(
    accessServices,
    BunHttpClient.layerOptions({ unix: socketPath, redirect: 'manual' }),
  )

  const app = Layer.effectDiscard(
    Effect.gen(function* () {
      yield* acquireDataDirLock(options.dataDir)
      const scope = yield* Effect.scope
      const access = yield* Access
      if (options.publicUrl !== undefined) {
        yield* access.setPublicUrl(publicUrlText(options.publicUrl))
      }
      const stored = yield* access.publicUrl.pipe(Effect.orElseSucceed(() => undefined))
      const publicUrl = options.publicUrl ?? storedPublicUrl(stored)
      const secureCookie = publicUrl?.protocol === 'https:'

      const appKey = yield* Ref.make<AppKeyValue | undefined>(undefined)
      const child = yield* Ref.make<ServeProcess | undefined>(undefined)
      const stopping = yield* Ref.make(false)
      const unlocked = Ref.get(appKey).pipe(Effect.map(key => key !== undefined))
      let crashes = 0

      const initialState = yield* Effect.gen(function* () {
        if (!managed) return { protocol: 1, activeVersion: VERSION } satisfies ServiceState
        yield* cleanupStaging(options.dataDir)
        const existing = yield* loadState(options.dataDir).pipe(
          Effect.orElseSucceed(() => undefined),
        )
        let state: ServiceState = existing ?? { protocol: 1, activeVersion: VERSION }
        if (existing === undefined) yield* saveState(options.dataDir, state).pipe(Effect.ignore)
        const pendingTrial = state.update
        if (pendingTrial !== undefined && pendingTrial.status === 'trialling') {
          yield* restoreDatabase(
            options.dataDir,
            databasePath(options.dataDir),
            pendingTrial.id,
          ).pipe(
            Effect.tapError(error =>
              Console.error(`warning: could not restore the pre-update database: ${error.message}`),
            ),
            Effect.ignore,
          )
          state = {
            ...state,
            activeVersion: pendingTrial.fromVersion,
            update: {
              ...pendingTrial,
              status: 'rolled-back',
              reason: `launcher restarted while update ${pendingTrial.id} was pending`,
            },
          }
          yield* saveState(options.dataDir, state).pipe(Effect.ignore)
          yield* removeBackup(options.dataDir, pendingTrial.id)
        }
        return state
      })
      const serviceState = yield* Ref.make<ServiceState>(initialState)

      const persistState = (next: ServiceState) =>
        saveState(options.dataDir, next).pipe(Effect.andThen(Ref.set(serviceState, next)))

      const spawnServe = Effect.fn('spawnServe')(function* (version: string) {
        const key = yield* Ref.get(appKey)
        if (key === undefined) return yield* launcherError('serve is locked')
        const fs = yield* FileSystem.FileSystem
        let executable = process.execPath
        const prefix: Array<string> = []
        if (options.entrypoint !== undefined) {
          prefix.push(options.entrypoint)
        } else {
          const candidate = versionBinary(options.dataDir, version)
          const candidateExists = yield* fs
            .exists(candidate)
            .pipe(Effect.orElseSucceed(() => false))
          if (candidateExists) executable = candidate
        }
        const command = [
          executable,
          ...prefix,
          'serve',
          '--data-dir',
          options.dataDir,
          '--dist-dir',
          options.distDir,
          '--skills-dir',
          options.skillsDir,
          '--child',
        ]
        if (publicUrl !== undefined) command.push('--public-url', publicUrlText(publicUrl))
        const processChild = yield* Effect.try({
          try: () =>
            Bun.spawn({
              cmd: command,
              stdin: 'pipe',
              stdout: 'inherit',
              stderr: 'inherit',
            }),
          catch: () => launcherError('failed to spawn serve'),
        })
        yield* Effect.tryPromise({
          try: () =>
            Promise.resolve(processChild.stdin.write(encodeKeyFrame(key))).then(() => undefined),
          catch: () => launcherError('failed to write the app-key frame'),
        }).pipe(
          Effect.catch(() =>
            Effect.sync(() => {
              processChild.kill()
            }).pipe(Effect.flatMap(() => launcherError('failed to write the app-key frame'))),
          ),
        )
        return processChild
      })

      const supervise = Effect.fn('supervise')(function* (
        first: ServeProcess,
        firstStartedAt: number,
      ) {
        let processChild = first
        let startedAt = firstStartedAt
        for (;;) {
          const code = yield* Effect.promise(() => processChild.exited)
          const current = yield* Ref.get(child)
          if (current !== processChild) return
          yield* Ref.set(child, undefined)
          if ((yield* Ref.get(stopping)) || (yield* Ref.get(appKey)) === undefined) return
          const now = yield* Clock.currentTimeMillis
          if (now - startedAt > 10_000) crashes = 0
          const delay = Math.min(250 * 2 ** crashes, 5_000)
          crashes += 1
          yield* Console.error(`serve exited with code ${code}; restarting in ${delay}ms`)
          yield* Effect.sleep(delay)
          const state = yield* Ref.get(serviceState)
          const respawned = yield* spawnServe(state.activeVersion).pipe(
            Effect.orElseSucceed(() => undefined),
          )
          if (respawned === undefined) return
          processChild = respawned
          startedAt = yield* Clock.currentTimeMillis
          yield* Ref.set(child, processChild)
        }
      })

      const adoptChild = Effect.fn('adoptChild')(function* (processChild: ServeProcess) {
        const startedAt = yield* Clock.currentTimeMillis
        yield* Ref.set(child, processChild)
        yield* Console.log(`serve child pid=${processChild.pid}`)
        yield* Effect.forkIn(supervise(processChild, startedAt), scope)
      })

      const startServe = Effect.gen(function* () {
        if ((yield* Ref.get(stopping)) || (yield* Ref.get(appKey)) === undefined) return
        if ((yield* Ref.get(child)) !== undefined) return
        const state = yield* Ref.get(serviceState)
        const processChild = yield* spawnServe(state.activeVersion)
        yield* adoptChild(processChild)
      })

      const stopChild = Effect.fnUntraced(function* () {
        const running = yield* Ref.get(child)
        if (running === undefined) return
        yield* Ref.set(child, undefined)
        running.kill()
        yield* Effect.timeoutOrElse(Effect.promise(() => running.exited).pipe(Effect.asVoid), {
          duration: STOP_TIMEOUT_MS,
          orElse: () => Effect.void,
        })
        if (running.exitCode === null) {
          running.kill(9)
          yield* Effect.promise(() => running.exited).pipe(Effect.asVoid, Effect.ignore)
        }
      })

      const waitReady = Effect.fn('waitReady')(function* (
        processChild: ServeProcess,
        timeoutMs: number,
      ) {
        const fs = yield* FileSystem.FileSystem
        const deadline = yield* Clock.currentTimeMillis.pipe(Effect.map(now => now + timeoutMs))
        for (;;) {
          if (processChild.exitCode !== null) return false
          if (yield* fs.exists(socketPath)) return true
          const now = yield* Clock.currentTimeMillis
          if (now >= deadline) return false
          yield* Effect.sleep(100)
        }
      })

      const clearStaleSocket = Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        yield* fs.remove(socketPath, { force: true }).pipe(Effect.ignore)
      })

      const performTrial = Effect.fn('performTrial')(function* (record: UpdateRecord) {
        const database = databasePath(options.dataDir)
        const state = yield* Ref.get(serviceState)
        const backedUp = yield* backupDatabase(options.dataDir, database, record.id).pipe(
          Effect.as(true),
          Effect.catch(error =>
            Console.error(`db backup failed: ${error.message}`).pipe(Effect.as(false)),
          ),
        )
        if (!backedUp) {
          const failed: ServiceState = {
            ...state,
            update: { ...record, status: 'failed', reason: 'db backup failed' },
          }
          yield* persistState(failed).pipe(Effect.ignore)
          yield* startServe.pipe(Effect.ignore)
          return { status: 'failed', reason: 'db backup failed' } satisfies LauncherReply
        }
        const trialling: ServiceState = {
          ...state,
          update: { ...record, status: 'trialling' },
        }
        yield* persistState(trialling).pipe(Effect.ignore)
        yield* clearStaleSocket
        const trialOutcome = yield* Effect.gen(function* () {
          const processChild = yield* spawnServe(record.targetVersion)
          const ready = yield* waitReady(processChild, TRIAL_READY_TIMEOUT_MS)
          return { processChild, ready }
        }).pipe(
          Effect.tapError(error =>
            Console.error(`could not start blob-1 ${record.targetVersion}: ${error.message}`),
          ),
          Effect.orElseSucceed(() => undefined),
        )
        if (trialOutcome !== undefined && trialOutcome.ready) {
          const committed: ServiceState = {
            ...trialling,
            activeVersion: record.targetVersion,
            update: { ...record, status: 'committed' },
          }
          yield* persistState(committed).pipe(Effect.ignore)
          yield* removeBackup(options.dataDir, record.id)
          yield* adoptChild(trialOutcome.processChild)
          yield* Effect.forkIn(
            Effect.gen(function* () {
              yield* repointLaunchers(options.dataDir, record.targetVersion)
              const keep = new Set([record.targetVersion, record.fromVersion, VERSION])
              yield* pruneVersions(options.dataDir, keep).pipe(
                Effect.catch(error =>
                  Console.error(`warning: could not prune old versions: ${error.message}`),
                ),
              )
            }),
            scope,
          )
          return { status: 'committed', version: record.targetVersion } satisfies LauncherReply
        }
        if (trialOutcome !== undefined && trialOutcome.processChild.exitCode === null) {
          trialOutcome.processChild.kill()
          yield* Effect.promise(() => trialOutcome.processChild.exited).pipe(Effect.ignore)
        }
        const reason =
          trialOutcome === undefined
            ? 'the new version could not start'
            : trialOutcome.processChild.exitCode !== null
              ? `the new version exited with code ${String(trialOutcome.processChild.exitCode)} before becoming ready`
              : 'the new version did not become ready in time'
        yield* restoreDatabase(options.dataDir, database, record.id).pipe(
          Effect.tapError(error =>
            Console.error(`warning: could not restore the pre-update database: ${error.message}`),
          ),
          Effect.ignore,
        )
        const rolledBack: ServiceState = {
          ...trialling,
          activeVersion: record.fromVersion,
          update: { ...record, status: 'rolled-back', reason },
        }
        yield* persistState(rolledBack).pipe(Effect.ignore)
        yield* removeBackup(options.dataDir, record.id)
        yield* clearStaleSocket
        yield* startServe.pipe(Effect.ignore)
        return { status: 'rolled-back', reason } satisfies LauncherReply
      })

      const applyUpdate = Effect.fn('applyUpdate')(function* (
        targetVersion: string,
        allowDowngrade: boolean,
      ) {
        const state = yield* Ref.get(serviceState)
        const reject = (reason: string): LauncherReply => ({ status: 'rejected', reason })
        const pending = state.update
        if (
          pending !== undefined &&
          (pending.status === 'pending' || pending.status === 'trialling')
        ) {
          return reject('an update is already in progress')
        }
        const current = tryParseVersion(state.activeVersion)
        const target = tryParseVersion(targetVersion)
        if (current === undefined || target === undefined) return reject('unparseable version')
        if (!upgradeAllowed(current, target, allowDowngrade)) {
          return reject('downgrade requires --allow-downgrade')
        }
        if (!(yield* installedVersion(options.dataDir, targetVersion))) {
          return reject('target version is not installed')
        }
        const probeOk = yield* probeVersion(versionBinary(options.dataDir, targetVersion)).pipe(
          Effect.orElseSucceed(() => false),
        )
        if (!probeOk) {
          return reject('target release does not support supervised updates')
        }
        const now = yield* Clock.currentTimeMillis
        const record: UpdateRecord = {
          id: `update-${now}-${process.pid}`,
          fromVersion: state.activeVersion,
          targetVersion,
          status: 'pending',
        }
        const next: ServiceState = { ...state, update: record }
        yield* persistState(next).pipe(Effect.ignore)
        if ((yield* Ref.get(appKey)) === undefined) {
          return { status: 'staged' }
        }
        yield* stopChild()
        return yield* performTrial(record)
      })

      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          yield* Ref.set(stopping, true)
          const running = yield* Ref.get(child)
          running?.kill()
        }),
      )

      if (managed) {
        const controlPath = launcherSocketPath(options.dataDir)
        const fs = yield* FileSystem.FileSystem
        yield* fs.remove(controlPath, { force: true }).pipe(Effect.ignore)
        const handlerContext = yield* Effect.context<FileSystem.FileSystem>()

        const handleRequest = Effect.fn('handleRequest')(function* (
          line: string,
        ): Effect.fn.Return<LauncherReply, never, FileSystem.FileSystem> {
          const request = yield* parseLauncherRequest(line)
          if (request === undefined) {
            return { status: 'rejected', reason: 'bad request' }
          }
          if (request.type === 'status') {
            const state = yield* Ref.get(serviceState)
            const key = yield* Ref.get(appKey)
            return {
              status: 'ok',
              activeVersion: state.activeVersion,
              runningVersion: VERSION,
              unlocked: key !== undefined,
              update: state.update,
            }
          }
          return yield* applyUpdate(request.targetVersion, request.allowDowngrade ?? false)
        })

        const runWith = Effect.runPromiseWith(handlerContext)
        let chain: Promise<unknown> = Promise.resolve()
        const runHandler = (line: string) => {
          const next = chain.then(() => runWith(handleRequest(line)))
          chain = next.then(
            () => undefined,
            () => undefined,
          )
          return next
        }

        const buffers = new WeakMap<object, string>()
        const controlServer = Bun.listen({
          unix: controlPath,
          socket: {
            data(socket, data) {
              const key = socket as unknown as object
              const text = (buffers.get(key) ?? '') + Buffer.from(data).toString('utf-8')
              const newline = text.indexOf('\n')
              if (newline < 0) {
                buffers.set(key, text)
                return
              }
              const line = text.slice(0, newline)
              void runHandler(line).then(reply => {
                try {
                  socket.write(`${JSON.stringify(reply)}\n`)
                  socket.flush()
                  socket.end()
                } catch {
                  // oxlint-disable-next-line no-empty -- a vanished client needs no reply
                }
              })
            },
            error() {},
          },
        })
        yield* fs.chmod(controlPath, 0o600).pipe(Effect.ignore)
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            controlServer.stop(true)
          }).pipe(Effect.andThen(fs.remove(controlPath, { force: true }).pipe(Effect.ignore))),
        )
      }

      const lockedRedirect = Effect.gen(function* () {
        const hasKey = yield* access.hasKeyRecord
        if (!hasKey) return web(redirect('/setup'))
        const request = yield* HttpServerRequest.HttpServerRequest
        const session = yield* access.authenticate(request.headers.cookie)
        return web(redirect(session === undefined ? '/sign-in' : '/unlock'))
      }).pipe(
        Effect.catchTags({
          AccessError: () => Effect.succeed(empty(500)),
        }),
      )

      const fallback = Effect.gen(function* () {
        if (yield* unlocked) return yield* proxyHttp
        const request = yield* HttpServerRequest.HttpServerRequest
        if (apiPath(request.url)) return empty(404)
        return yield* lockedRedirect
      })

      const setup = Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        if (request.method !== 'GET' && request.method !== 'POST') return yield* fallback
        const exists = yield* access.hasKeyRecord
        if (exists) {
          return request.method === 'GET'
            ? web(redirect('/'))
            : web(setupPage(409, 'Setup has already been completed'))
        }
        if (request.method === 'GET') return web(setupPage())
        const form = new URLSearchParams(yield* request.text)
        const key = yield* decodeAppKey(formField(form, 'appKey'))
        const password = yield* decodePassword(formField(form, 'password'))
        return yield* access.setup(key, password).pipe(
          Effect.andThen(Effect.succeed(web(redirect('/sign-in')))),
          Effect.catchTags({
            AccessError: () =>
              Effect.succeed(web(setupPage(400, 'Enter both an app key and a web password'))),
            KeyAlreadyExists: () =>
              Effect.succeed(web(setupPage(400, 'Enter both an app key and a web password'))),
          }),
        )
      }).pipe(
        Effect.catchTags({
          AccessError: () => Effect.succeed(empty(500)),
          HttpServerError: () =>
            Effect.succeed(web(setupPage(400, 'Enter both an app key and a web password'))),
          SchemaError: () =>
            Effect.succeed(web(setupPage(400, 'Enter both an app key and a web password'))),
        }),
      )

      const signInLimiter = createRateLimiter(SIGNIN_LIMIT, SIGNIN_WINDOW_MS)
      const signIn = Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        if (request.method !== 'GET' && request.method !== 'POST') return yield* fallback
        const exists = yield* access.hasKeyRecord
        if (!exists) return web(redirect('/setup'))
        if (request.method === 'GET') {
          const session = yield* access.authenticate(request.headers.cookie)
          return session === undefined ? web(signInPage()) : web(redirect('/unlock'))
        }
        const key = `sign-in:${Option.getOrElse(request.remoteAddress, () => 'unknown')}`
        if (!(yield* signInLimiter.allow(key))) return web(signInPage(429, 'Too many attempts'))
        const form = new URLSearchParams(yield* request.text)
        const result = yield* access.signIn(formField(form, 'password') ?? '')
        if (result.type === 'missing-password') return web(redirect('/setup'))
        if (result.type === 'wrong-password') return web(signInPage(401, 'Wrong password'))
        return redirectWithCookie('/unlock', result.token, secureCookie)
      }).pipe(
        Effect.catchTags({
          AccessError: () => Effect.succeed(empty(500)),
          HttpServerError: () => Effect.succeed(empty(500)),
        }),
      )

      const unlockLimiter = createRateLimiter(UNLOCK_LIMIT, UNLOCK_WINDOW_MS)
      const unlock = Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        if (request.method !== 'GET' && request.method !== 'POST') return yield* fallback
        const exists = yield* access.hasKeyRecord
        if (!exists) return web(redirect('/setup'))
        const session = yield* access.authenticate(request.headers.cookie)
        if (session === undefined) return web(redirect('/sign-in'))
        if (yield* unlocked) return web(redirect('/'))
        if (request.method === 'GET') return web(unlockPage())
        const key = `unlock:${Option.getOrElse(request.remoteAddress, () => 'unknown')}`
        if (!(yield* unlockLimiter.allow(key))) return web(unlockPage(429, 'Too many attempts'))
        const form = new URLSearchParams(yield* request.text)
        const candidate = yield* decodeAppKey(formField(form, 'appKey'))
        const valid = yield* access.verifyAppKey(candidate)
        if (!valid) return web(unlockPage(401, 'Wrong app key'))
        yield* Ref.set(appKey, candidate)
        const state = yield* Ref.get(serviceState)
        const stagedTrial = managed && state.update?.status === 'pending' ? state.update : undefined
        if (stagedTrial !== undefined) {
          yield* clearStaleSocket
          const outcome = yield* performTrial(stagedTrial)
          if (outcome.status === 'committed') {
            yield* Console.log(`updated to ${stagedTrial.targetVersion}`)
          } else if (outcome.status === 'rolled-back') {
            yield* Console.error(`update rolled back: ${outcome.reason ?? ''}`)
          }
        } else {
          yield* startServe.pipe(Effect.mapError(() => launcherError('failed to start serve')))
        }
        const running = yield* Ref.get(child)
        if (running !== undefined) yield* waitForSocket(socketPath, running)
        return web(redirect('/'))
      }).pipe(
        Effect.catchTags({
          AccessError: () => Effect.succeed(empty(500)),
          HttpServerError: () => Effect.succeed(empty(500)),
          SchemaError: () => Effect.succeed(web(unlockPage(400, 'Enter the app key'))),
        }),
      )

      const router = yield* HttpRouter.HttpRouter
      yield* router.addAll([
        HttpRouter.route('*', '/setup', setup),
        HttpRouter.route('*', '/sign-in', signIn),
        HttpRouter.route('*', '/unlock', unlock),
        proxyWebSocketRoute(socketPath, publicUrl, unlocked),
        ...sessionRoutes(publicUrl, unlocked),
        HttpRouter.route('*', '*', fallback),
      ])
    }),
  ).pipe(HttpRouter.provideRequest(requestServices))

  const server = HttpRouter.serve(app, {
    disableLogger: true,
    disableListenLog: true,
  }).pipe(
    Layer.provide(BunHttpServer.layer({ hostname: options.hostname, port: options.port })),
    Layer.provide(accessServices),
  )
  return Layer.effectDiscard(
    Console.log(`listening on http://${options.hostname}:${options.port}`),
  ).pipe(Layer.provideMerge(server))
}

const apiPath = (url: string) => {
  const pathname = new URL(url, 'http://localhost').pathname
  return pathname === '/api' || pathname.startsWith('/api/')
}

const waitForSocket = Effect.fn('waitForSocket')(function* (
  path: string,
  child: { readonly exitCode: number | null },
) {
  const fs = yield* FileSystem.FileSystem
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (yield* fs.exists(path)) return true
    if (child.exitCode !== null) return false
    yield* Effect.sleep(50)
  }
  return false
})

export const runLauncher = (options: LauncherOptions) =>
  Layer.launch(launcherLayer(options)).pipe(
    Effect.provide(
      BunHttpClient.layerOptions({ unix: serveSocketPath(options.dataDir), redirect: 'manual' }),
    ),
  )
