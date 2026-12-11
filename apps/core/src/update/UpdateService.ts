import { Clock, Context, Effect, FileSystem, Layer } from 'effect'
import { FetchHttpClient, HttpClient } from 'effect/http'

import {
  installedVersion,
  launcherSocketPath,
  loadState,
  saveState,
  updateError,
  versionsDir,
  type ServiceState,
  type UpdateError,
} from './layout.ts'
import { installVersion, pruneVersions, resolveTarget } from './releases.ts'
import { requestLauncher } from './socket.ts'
import { compareVersions, parseVersion, upgradeAllowed, type Channel } from './version.ts'

export interface CheckResult {
  readonly channel: Channel
  readonly currentVersion: string
  readonly targetVersion: string
  readonly alreadyInstalled: boolean
  readonly updateAvailable: boolean
}

export interface ApplyResult {
  readonly status: 'committed' | 'staged' | 'rolled-back' | 'rejected' | 'failed' | 'current'
  readonly targetVersion: string
  readonly reason?: string
}

export interface UpdateStatus {
  readonly runningVersion: string
  readonly activeVersion: string
  readonly launcherLive: boolean
  readonly unlocked: boolean | undefined
  readonly update: unknown
  readonly installedVersions: ReadonlyArray<string>
}

export interface UpdateServiceShape {
  readonly check: (channel: Channel) => Effect.Effect<CheckResult, UpdateError>
  readonly apply: (
    channel: Channel,
    target?: string,
    allowDowngrade?: boolean,
  ) => Effect.Effect<ApplyResult, UpdateError>
  readonly status: () => Effect.Effect<UpdateStatus, UpdateError>
}

export class UpdateService extends Context.Service<UpdateService, UpdateServiceShape>()(
  '@blob-1/core/update/UpdateService',
) {}

type UpdateEnv = FileSystem.FileSystem | HttpClient.HttpClient

export const makeUpdateService = Effect.fn('makeUpdateService')(function* (
  dataDir: string,
  currentVersion: string,
) {
  const fsService = yield* FileSystem.FileSystem
  const socketPath = launcherSocketPath(dataDir)

  const check = Effect.fn('update.check')(function* (
    channel: Channel,
  ): Effect.fn.Return<CheckResult, UpdateError, UpdateEnv> {
    const targetVersion = yield* resolveTarget(channel)
    const alreadyInstalled = yield* installedVersion(dataDir, targetVersion)
    const current = parseVersion(currentVersion)
    const target = parseVersion(targetVersion)
    return {
      channel,
      currentVersion,
      targetVersion,
      alreadyInstalled,
      updateAvailable: compareVersions(target, current) > 0,
    }
  })

  const stageOffline = Effect.fn('update.stageOffline')(function* (
    targetVersion: string,
  ): Effect.fn.Return<ApplyResult, UpdateError, FileSystem.FileSystem> {
    const millis = yield* Clock.currentTimeMillis
    const existing = yield* loadState(dataDir)
    if (existing?.update?.status === 'trialling') {
      return yield* updateError(
        'a previous update is pending recovery; start `blob-1 serve` once before updating',
      )
    }
    const base: ServiceState = existing ?? {
      protocol: 1,
      activeVersion: currentVersion,
    }
    if (base.activeVersion === targetVersion) {
      return { status: 'current', targetVersion }
    }
    const next: ServiceState = {
      ...base,
      update: {
        id: `update-${millis}`,
        fromVersion: base.activeVersion,
        targetVersion,
        status: 'pending',
      },
    }
    yield* saveState(dataDir, next)
    return { status: 'staged', targetVersion }
  })

  const apply = Effect.fn('update.apply')(function* (
    channel: Channel,
    explicitTarget?: string,
    allowDowngrade = false,
  ): Effect.fn.Return<ApplyResult, UpdateError, UpdateEnv> {
    const targetVersion = explicitTarget ?? (yield* resolveTarget(channel))
    const current = parseVersion(currentVersion)
    const target = parseVersion(targetVersion)
    if (!upgradeAllowed(current, target, allowDowngrade)) {
      return yield* updateError(
        `${targetVersion} is not newer than ${currentVersion}; pass --allow-downgrade to switch anyway`,
      )
    }
    yield* installVersion(dataDir, targetVersion)
    const reply = yield* requestLauncher(socketPath, {
      type: 'apply-update',
      targetVersion,
      allowDowngrade,
    })
    const keep = new Set([targetVersion, currentVersion])
    const state = yield* loadState(dataDir)
    if (state !== undefined) keep.add(state.activeVersion)
    if (state?.update !== undefined) {
      keep.add(state.update.fromVersion)
      keep.add(state.update.targetVersion)
    }
    yield* pruneVersions(dataDir, keep)
    if (reply === undefined) {
      return yield* stageOffline(targetVersion)
    }
    if (reply.status === 'committed') return { status: 'committed', targetVersion }
    if (reply.status === 'staged') return { status: 'staged', targetVersion }
    return {
      status:
        reply.status === 'rolled-back'
          ? 'rolled-back'
          : reply.status === 'rejected'
            ? 'rejected'
            : 'failed',
      targetVersion,
      reason: reply.reason ?? 'no reason given',
    }
  })

  const status = Effect.fn('update.status')(function* (): Effect.fn.Return<
    UpdateStatus,
    UpdateError,
    FileSystem.FileSystem
  > {
    const fs = yield* FileSystem.FileSystem
    const state = yield* loadState(dataDir)
    const probe = yield* requestLauncher(socketPath, { type: 'status' }, 5_000).pipe(
      Effect.orElseSucceed(() => undefined),
    )
    const entries = yield* fs
      .readDirectory(versionsDir(dataDir))
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>))
    const installed: Array<string> = []
    for (const entry of entries) {
      if (entry.startsWith('.')) continue
      if (yield* installedVersion(dataDir, entry)) installed.push(entry)
    }
    return {
      runningVersion: currentVersion,
      activeVersion:
        typeof probe?.activeVersion === 'string'
          ? probe.activeVersion
          : (state?.activeVersion ?? currentVersion),
      launcherLive: probe !== undefined,
      unlocked: probe?.unlocked,
      update: probe?.update ?? state?.update,
      installedVersions: installed,
    }
  })

  const prepare = <A>(effect: Effect.Effect<A, UpdateError, UpdateEnv>) =>
    effect.pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FileSystem.FileSystem, fsService),
    )

  const prepareLocal = <A>(effect: Effect.Effect<A, UpdateError, FileSystem.FileSystem>) =>
    effect.pipe(Effect.provideService(FileSystem.FileSystem, fsService))

  return {
    check: channel => prepare(check(channel)),
    apply: (channel, target, allowDowngrade) => prepare(apply(channel, target, allowDowngrade)),
    status: () => prepareLocal(status()),
  } satisfies UpdateServiceShape
})

export const updateServiceLayer = (dataDir: string, currentVersion: string) =>
  Layer.effect(UpdateService, makeUpdateService(dataDir, currentVersion))
