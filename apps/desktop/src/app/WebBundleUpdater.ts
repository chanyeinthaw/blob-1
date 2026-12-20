import {
  DESKTOP_BRIDGE_VERSION,
  WEB_BUNDLE_MANIFEST_FILE,
  WebBundleManifest,
  type DesktopWebUpdateState,
} from '@blob-1/contracts'
import { Context, Data, Effect, FileSystem, Layer, Option, Path, Ref, Schema } from 'effect'
import * as Electron from 'electron'
import * as NodeCrypto from 'node:crypto'

import { ElectronApp } from '../electron/ElectronApp.ts'
import { ElectronWindow } from '../electron/ElectronWindow.ts'
import { DESKTOP_WEB_UPDATE_STATE } from '../ipc/channels.ts'
import { ServerConfigStore } from './ServerConfigStore.ts'

const RELEASES_URL = 'https://github.com/chanyeinthaw/blob-1/releases'
const CHECK_THROTTLE_MS = 60_000
const IDLE_STATE: DesktopWebUpdateState = { status: 'idle' }
const SHA256_RE = /^[a-f0-9]{64}$/

const WebBundleManifestJson = Schema.fromJsonString(WebBundleManifest)
const decodeManifestJson = Schema.decodeUnknownOption(WebBundleManifestJson)
const decodeManifest = Schema.decodeUnknownOption(WebBundleManifest)
const encodeManifestJson = Schema.encodeEffect(WebBundleManifestJson)

class BundleUpdateError extends Data.TaggedError('BundleUpdateError')<{
  readonly message: string
}> {}

interface PendingUpdate {
  readonly origin: string
  readonly manifest: WebBundleManifest
}

function sha256Hex(bytes: Uint8Array | string): string {
  return NodeCrypto.createHash('sha256').update(bytes).digest('hex')
}

function isSafeRelativePath(rel: string): boolean {
  if (!rel || rel.startsWith('/') || rel.includes('\0') || rel.includes('\\')) return false
  return rel.split('/').every(seg => seg.length > 0 && seg !== '.' && seg !== '..')
}

function computeManifestHash(manifest: WebBundleManifest): string {
  const sorted = manifest.files.toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const summary = [
    manifest.version,
    String(manifest.protocolVersion),
    String(manifest.minBridgeVersion),
    ...sorted.map(file => `${file.path}:${file.sha256}`),
  ].join('\n')
  return sha256Hex(summary)
}

function isValidManifest(manifest: WebBundleManifest): boolean {
  if (!SHA256_RE.test(manifest.hash) || manifest.files.length === 0) return false
  const hasIndex = manifest.files.some(file => file.path === 'index.html')
  if (!hasIndex) return false
  const allSafe = manifest.files.every(
    file => isSafeRelativePath(file.path) && SHA256_RE.test(file.sha256),
  )
  return allSafe && computeManifestHash(manifest) === manifest.hash
}

const fetchRemoteManifest = (origin: string): Effect.Effect<WebBundleManifest | null> =>
  Effect.tryPromise({
    try: async () => {
      const response = await Electron.net.fetch(`${origin}/${WEB_BUNDLE_MANIFEST_FILE}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) return null
      const parsed = decodeManifest(await response.json())
      if (Option.isNone(parsed)) return null
      return isValidManifest(parsed.value) ? parsed.value : null
    },
    catch: () => null,
  }).pipe(Effect.orElseSucceed(() => null))

const fetchVerifiedFile = (origin: string, relPath: string, expectedSha256: string) =>
  Effect.tryPromise({
    try: async () => {
      const response = await Electron.net.fetch(`${origin}/${relPath}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(30_000),
      })
      if (!response.ok) {
        throw new BundleUpdateError({ message: `HTTP ${response.status} fetching ${relPath}` })
      }
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (sha256Hex(bytes) !== expectedSha256) {
        throw new BundleUpdateError({ message: `Checksum mismatch for ${relPath}` })
      }
      return bytes
    },
    catch: cause =>
      cause instanceof BundleUpdateError
        ? cause
        : new BundleUpdateError({ message: `Failed fetching ${relPath}` }),
  })

export class WebBundleUpdater extends Context.Service<
  WebBundleUpdater,
  {
    readonly assetDirectoryRef: Ref.Ref<string>
    readonly getState: Effect.Effect<DesktopWebUpdateState>
    readonly init: (isDevelopment: boolean) => Effect.Effect<void>
    readonly check: (options?: {
      readonly force?: boolean
      readonly throttled?: boolean
    }) => Effect.Effect<void>
    readonly apply: Effect.Effect<void>
    readonly syncForServer: (origin: string) => Effect.Effect<void>
  }
>()('@blob-1/desktop/app/WebBundleUpdater') {
  static readonly layer = Layer.effect(
    WebBundleUpdater,
    Effect.gen(function* () {
      const electronApp = yield* ElectronApp
      const electronWindow = yield* ElectronWindow
      const configStore = yield* ServerConfigStore
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const meta = yield* electronApp.metadata

      const bundledWebDir = meta.isPackaged
        ? path.join(meta.resourcesPath, 'web')
        : path.resolve(meta.appPath, '../web/dist')
      const bundlesRoot = path.join(meta.userDataPath, 'web-bundles')

      const assetDirectoryRef = yield* Ref.make(bundledWebDir)
      const stateRef = yield* Ref.make<DesktopWebUpdateState>(IDLE_STATE)
      const pendingRef = yield* Ref.make<PendingUpdate | null>(null)
      const enabledRef = yield* Ref.make(false)
      const inFlightRef = yield* Ref.make(false)
      const lastCheckRef = yield* Ref.make(0)

      const publishState = Effect.fn('desktop.webUpdate.publishState')(function* (
        next: DesktopWebUpdateState,
      ) {
        yield* Ref.set(stateRef, next)
        yield* electronWindow.send(DESKTOP_WEB_UPDATE_STATE, next)
      })

      const readLocalManifest = Effect.fn('desktop.webUpdate.readLocalManifest')(function* (
        dir: string,
      ) {
        const raw = yield* fs
          .readFileString(path.join(dir, WEB_BUNDLE_MANIFEST_FILE))
          .pipe(Effect.orElseSucceed(() => ''))
        const parsed = decodeManifestJson(raw)
        if (Option.isNone(parsed)) return null
        return isValidManifest(parsed.value) ? parsed.value : null
      })

      const isCachedBundleValid = Effect.fn('desktop.webUpdate.isCachedValid')(function* (
        dir: string,
        expectedHash: string,
      ) {
        const local = yield* readLocalManifest(dir)
        if (!local || local.hash !== expectedHash) return false
        if (local.minBridgeVersion > DESKTOP_BRIDGE_VERSION) return false
        return yield* fs
          .exists(path.join(dir, 'index.html'))
          .pipe(Effect.orElseSucceed(() => false))
      })

      const pruneBundles = Effect.fn('desktop.webUpdate.prune')(function* (activeHash: string) {
        const referenced = yield* configStore.referencedBundleHashes
        const empty: ReadonlyArray<string> = []
        const entries = yield* fs.readDirectory(bundlesRoot).pipe(Effect.orElseSucceed(() => empty))
        for (const entry of entries) {
          if (entry === activeHash || referenced.has(entry) || entry.startsWith('.tmp-')) continue
          yield* fs.remove(path.join(bundlesRoot, entry), { recursive: true }).pipe(Effect.ignore)
        }
      })

      const downloadToTarget = Effect.fn('desktop.webUpdate.download')(function* (
        origin: string,
        manifest: WebBundleManifest,
        targetDir: string,
      ) {
        if (yield* isCachedBundleValid(targetDir, manifest.hash)) return
        yield* fs
          .makeDirectory(bundlesRoot, { recursive: true })
          .pipe(
            Effect.mapError(
              () => new BundleUpdateError({ message: 'Failed creating bundle cache' }),
            ),
          )
        const stagingDir = path.join(bundlesRoot, `.tmp-${manifest.hash}-${Date.now()}`)
        const writeAll = Effect.gen(function* () {
          yield* fs.makeDirectory(stagingDir, { recursive: true })
          yield* Effect.forEach(
            manifest.files,
            file =>
              Effect.gen(function* () {
                const bytes = yield* fetchVerifiedFile(origin, file.path, file.sha256)
                const destination = path.join(stagingDir, file.path)
                yield* fs.makeDirectory(path.dirname(destination), { recursive: true })
                yield* fs.writeFile(destination, bytes)
              }),
            { concurrency: 6 },
          )
          const serialized = yield* encodeManifestJson(manifest)
          yield* fs.writeFileString(
            path.join(stagingDir, WEB_BUNDLE_MANIFEST_FILE),
            `${serialized}\n`,
          )
          yield* fs.remove(targetDir, { recursive: true }).pipe(Effect.ignore)
          yield* fs.rename(stagingDir, targetDir)
        }).pipe(
          Effect.mapError(err =>
            err instanceof BundleUpdateError
              ? err
              : new BundleUpdateError({ message: 'Failed writing web bundle' }),
          ),
          Effect.onError(() => fs.remove(stagingDir, { recursive: true }).pipe(Effect.ignore)),
        )
        yield* writeAll
      })

      const installAndActivate = Effect.fn('desktop.webUpdate.installAndActivate')(function* (
        origin: string,
        manifest: WebBundleManifest,
      ) {
        yield* publishState({ status: 'updating', version: manifest.version })
        const targetDir = path.join(bundlesRoot, manifest.hash)
        const downloaded = yield* downloadToTarget(origin, manifest, targetDir).pipe(
          Effect.as(true),
          Effect.catch(err =>
            publishState({ status: 'error', message: err.message }).pipe(Effect.as(false)),
          ),
        )
        if (!downloaded) return
        yield* Ref.set(assetDirectoryRef, targetDir)
        yield* Ref.set(pendingRef, null)
        yield* configStore.setBundleHash(origin, manifest.hash)
        yield* pruneBundles(manifest.hash)
        yield* publishState(IDLE_STATE)
        yield* electronWindow.reload
      })

      const withFlightLock = <A>(effect: Effect.Effect<A>) =>
        Effect.gen(function* () {
          const acquired = yield* Ref.modify(inFlightRef, busy =>
            busy ? ([false, true] as const) : ([true, true] as const),
          )
          if (!acquired) return
          yield* effect.pipe(Effect.ensuring(Ref.set(inFlightRef, false)))
        })

      const init = Effect.fn('desktop.webUpdate.init')(function* (isDevelopment: boolean) {
        yield* Ref.set(enabledRef, !isDevelopment)
        if (isDevelopment) return
        const origin = yield* configStore.getServerUrl
        if (!origin) return
        const cachedHash = yield* configStore.getBundleHash(origin)
        if (!cachedHash || !SHA256_RE.test(cachedHash)) return
        const candidateDir = path.join(bundlesRoot, cachedHash)
        if (yield* isCachedBundleValid(candidateDir, cachedHash)) {
          yield* Ref.set(assetDirectoryRef, candidateDir)
        }
      })

      const evaluateCheck = Effect.fn('desktop.webUpdate.evaluateCheck')(function* (
        force: boolean,
      ) {
        const origin = yield* configStore.getServerUrl
        if (!origin) {
          yield* Ref.set(pendingRef, null)
          yield* publishState(IDLE_STATE)
          return
        }
        const remote = yield* fetchRemoteManifest(origin)
        if (!remote) return
        if (remote.minBridgeVersion > DESKTOP_BRIDGE_VERSION) {
          yield* Ref.set(pendingRef, null)
          yield* publishState({
            status: 'desktop-required',
            version: remote.version,
            minBridgeVersion: remote.minBridgeVersion,
          })
          return
        }
        const activeDir = yield* Ref.get(assetDirectoryRef)
        const active = yield* readLocalManifest(activeDir)
        if (active && remote.hash === active.hash) {
          yield* Ref.set(pendingRef, null)
          yield* publishState(IDLE_STATE)
          return
        }
        const protocolChanged = active !== null && remote.protocolVersion !== active.protocolVersion
        if (force || protocolChanged) {
          yield* installAndActivate(origin, remote)
          return
        }
        yield* Ref.set(pendingRef, { origin, manifest: remote })
        yield* publishState({
          status: 'available',
          version: remote.version,
          hash: remote.hash,
        })
      })

      const check = Effect.fn('desktop.webUpdate.check')(function* (options?: {
        readonly force?: boolean
        readonly throttled?: boolean
      }) {
        if (!(yield* Ref.get(enabledRef))) return
        const now = Date.now()
        if (options?.throttled && now - (yield* Ref.get(lastCheckRef)) < CHECK_THROTTLE_MS) return
        yield* Ref.set(lastCheckRef, now)
        yield* withFlightLock(evaluateCheck(options?.force === true))
      })

      const apply = Effect.fn('desktop.webUpdate.apply')(function* () {
        if (!(yield* Ref.get(enabledRef))) return
        const current = yield* Ref.get(stateRef)
        if (current.status === 'desktop-required') {
          yield* Effect.promise(() => Electron.shell.openExternal(RELEASES_URL))
          return
        }
        if (current.status === 'updating') return
        yield* withFlightLock(
          Effect.gen(function* () {
            const pending = yield* Ref.get(pendingRef)
            const origin = yield* configStore.getServerUrl
            if (pending && origin === pending.origin) {
              yield* installAndActivate(pending.origin, pending.manifest)
              return
            }
            yield* evaluateCheck(true)
          }),
        )
      })

      const syncForServer = Effect.fn('desktop.webUpdate.syncForServer')(function* (
        origin: string,
      ) {
        if (!(yield* Ref.get(enabledRef))) return
        yield* withFlightLock(
          Effect.gen(function* () {
            const remote = yield* fetchRemoteManifest(origin)
            const activeDir = yield* Ref.get(assetDirectoryRef)
            if (!remote) {
              yield* Ref.set(pendingRef, null)
              yield* publishState(IDLE_STATE)
              if (activeDir !== bundledWebDir) {
                yield* Ref.set(assetDirectoryRef, bundledWebDir)
                yield* configStore.setBundleHash(origin, null)
                yield* electronWindow.reload
              }
              return
            }
            if (remote.minBridgeVersion > DESKTOP_BRIDGE_VERSION) {
              yield* Ref.set(pendingRef, null)
              yield* publishState({
                status: 'desktop-required',
                version: remote.version,
                minBridgeVersion: remote.minBridgeVersion,
              })
              return
            }
            const active = yield* readLocalManifest(activeDir)
            if (active && remote.hash === active.hash) {
              yield* Ref.set(pendingRef, null)
              yield* configStore.setBundleHash(
                origin,
                activeDir === bundledWebDir ? null : remote.hash,
              )
              yield* publishState(IDLE_STATE)
              return
            }
            yield* installAndActivate(origin, remote)
          }),
        )
      })

      return WebBundleUpdater.of({
        assetDirectoryRef,
        getState: Ref.get(stateRef),
        init,
        check,
        apply: apply(),
        syncForServer,
      })
    }),
  )
}
