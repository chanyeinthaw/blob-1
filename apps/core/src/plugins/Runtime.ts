/* oxlint-disable eslint/complexity, anti-slop/no-runtime-typeof, anti-slop/no-conditional-empty-object-spread, anti-slop/no-unknown-parameters, unicorn/consistent-function-scoping -- The host protocol adapter demultiplexes heterogeneous validated wire frames and mirrors their branch structure. */
import {
  Clock,
  Deferred,
  Effect,
  Exit,
  FiberSet,
  FileSystem,
  Option,
  Path,
  Predicate,
  Result,
  Schema,
  Scope,
  Semaphore,
  Sink,
  Stream,
} from 'effect'
import { Context, Layer } from 'effect'
import { Base64 } from 'effect/encoding'
import { ChildProcessSpawner } from 'effect/process'
import { SqlClient } from 'effect/sql'

import {
  matchHttpRoutePath,
  pluginRpcError,
  PROTOCOL_VERSION,
  type AgentInput,
  type CompletionRequest as WireCompletionRequest,
  type HttpRoute,
  type LlmCompletionChunk,
  type PluginRpcHandlers,
  type ToolRegistration,
} from '@blob-1/plugin-protocol'
import { createBackup } from '../backup/create.ts'
import { AgentInbox } from '../loops/AgentInbox.ts'
import type { InboxEntry } from '../loops/AgentInbox.ts'
import type { Meta } from '../memory/types.ts'
import { backend, Messengers, type Messenger } from '../messengers/index.ts'
import type { DecisionRequest, DecisionResponse, LlmClient } from '../models/index.ts'
import { PluginSecrets, PluginSecretsHook } from '../secrets/PluginSecrets.ts'
import { PluginKv } from '../store/PluginKv.ts'
import type { AppKey } from '../store/crypto.ts'
import { storeError } from '../store/errors.ts'
import { ToolError, type Tool, type ToolContext } from '../toolkit/Tool.ts'
import { ipcError, pluginError, PluginError, type PluginIpcError } from './errors.ts'
import {
  appendPluginLog,
  ensurePluginDataDir,
  extractVersion,
  pathExists,
  tailPluginLog,
} from './files.ts'
import {
  PLUGIN_HOST_ENTRYPOINT,
  pluginBundlePath,
  pluginDataDir,
  pluginUiPath,
  pluginVersionDir,
} from './paths.ts'
import { PluginChangeEvents } from './events.ts'
import { PluginStore } from './PluginStore.ts'
import {
  openWorkerEndpoint,
  spawnPluginHost,
  type HostEvent,
  type PluginHost,
  type WorkerEndpoint,
} from './ipc.ts'

const READY_TIMEOUT_MS = 30_000
const DRAIN_TIMEOUT_MS = 5_000
const STOP_TIMEOUT_MS = 3_000
const STABLE_AFTER_MS = 10 * 60 * 1000
const CRASH_WINDOW_MS = 10 * 60 * 1000
const CRASH_LIMIT = 5
const HOST_BACKOFF_BASE_MS = 1_000
const HOST_BACKOFF_MAX_MS = 30_000
const HOST_STABLE_AFTER_MS = 30_000

interface ResolveModel {
  (
    agentId: string,
    role: 'main' | 'utility',
  ): Effect.Effect<LlmClient, { readonly message: string }>
}

interface DecideWithModel {
  (
    agentId: string,
    request: DecisionRequest,
  ): Effect.Effect<DecisionResponse, { readonly message: string }>
}

export interface PluginRuntimeConfig {
  readonly dataDir: string
  readonly appKey: AppKey
  readonly workspaceForAgent: (agentId: string) => string
  readonly resolveModel: ResolveModel
  readonly decide: DecideWithModel
  readonly hostEntrypoint?: string
  readonly stableAfterMs?: number
  readonly crashWindowMs?: number
  readonly crashBackoffBaseMs?: number
}

interface PluginHttpInput {
  readonly plugin: string
  readonly agent: string
  readonly wildcard: string
  readonly request: Request
  readonly signedIn: boolean
  readonly remoteAddr?: string
}

export interface PluginRuntimeStatus {
  readonly plugin: string
  readonly agentId: string
  readonly version: number | null
  readonly status: 'running' | 'starting' | 'stopped' | 'error'
  readonly error: string | null
  readonly instance: string | null
}

export interface PluginRuntimeService {
  readonly start: (plugin: string, agentId: string) => Effect.Effect<void, PluginError>
  readonly reload: (plugin: string, agentId: string) => Effect.Effect<void, PluginError>
  readonly stop: (plugin: string, agentId: string) => Effect.Effect<void, PluginError>
  readonly restartForSecret: (plugin: string, agentId: string) => Effect.Effect<void>
  readonly tools: (context: ToolContext) => Effect.Effect<ReadonlyArray<Tool>>
  readonly handleHttp: (input: PluginHttpInput) => Effect.Effect<Response>
  readonly statuses: (agentId?: string) => Effect.Effect<ReadonlyArray<PluginRuntimeStatus>>
}

export interface PluginSecretsRestartHook {
  readonly layer: Layer.Layer<PluginSecretsHook>
  readonly connect: (runtime: PluginRuntimeService) => void
}

export const makePluginSecretsRestartHook = () => {
  let runtime: PluginRuntimeService | undefined
  return {
    layer: Layer.succeed(
      PluginSecretsHook,
      PluginSecretsHook.of({
        onPluginSecretChanged: Effect.fn('PluginSecretsHook.onPluginSecretChanged')(
          (plugin: string, agentId: string) =>
            Effect.suspend(() => runtime?.restartForSecret(plugin, agentId) ?? Effect.void),
        ),
      }),
    ),
    connect: next => {
      runtime = next
    },
  } satisfies PluginSecretsRestartHook
}

export class PluginRuntime extends Context.Service<PluginRuntime, PluginRuntimeService>()(
  '@blob-1/core/plugins/Runtime/PluginRuntime',
) {
  static readonly layer = (config: PluginRuntimeConfig) =>
    Layer.effect(PluginRuntime, makePluginRuntime(config))
}

interface WorkerInstance {
  readonly key: string
  readonly plugin: string
  readonly agentId: string
  readonly version: number
  readonly hash: string
  readonly endpoint: WorkerEndpoint
  readonly readySignal: Deferred.Deferred<void, PluginIpcError>
  tools: ReadonlyArray<ToolRegistration>
  routes: ReadonlyArray<HttpRoute>
  messenger: string | undefined
  messengerRegistered: boolean
  ready: boolean
  stopping: boolean
  startedAt: number
}

interface Slot {
  readonly plugin: string
  readonly agentId: string
  current: WorkerInstance | undefined
  disabled: boolean
  crashes: Array<number>
  rollbackVersion: number | undefined
  restartGeneration: number
  lastError: string | undefined
}

const slotKey = (plugin: string, agentId: string) => `${plugin}\u0000${agentId}`
const workerBase = (plugin: string, agentId: string) => `${plugin}@${agentId}`
const base64Encode = (bytes: Uint8Array) => Base64.encode(bytes)
const base64Decode = (text: string) => new Uint8Array(Result.getOrThrow(Base64.decode(text)))

const headersFromPairs = (pairs: ReadonlyArray<readonly [string, string]>) => {
  const headers = new Headers()
  for (const [name, value] of pairs) headers.append(name, value)
  return headers
}

const pathInside = (path: string, root: string | undefined, sep: string) =>
  root !== undefined && (path === root || path.startsWith(`${root}${sep}`))

const stringifyJson = globalThis.JSON.stringify
const decodeArgs = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))

const asJson = (value: unknown) => {
  // SAFETY: every caller either received the value from Schema.Json-validated storage or constructs only JSON primitives, arrays and objects.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- structural typed response objects do not carry Schema.Json's index signature.
  return value as Schema.Json
}

const jsonResult = (values: ReadonlyArray<Schema.Json>) => {
  if (values.every(value => typeof value === 'string')) return values.join('')
  if (values.length === 1) return stringifyJson(values[0])
  return stringifyJson(values)
}

const waitInFlight = Effect.fnUntraced(function* (
  endpoint: WorkerEndpoint,
  deadline: number,
  // oxlint-disable-next-line anti-slop/no-return-type-annotations -- direct recursion requires a stable effect boundary
): Effect.fn.Return<void> {
  const count = yield* endpoint.inFlight
  const now = yield* Clock.currentTimeMillis
  if (count === 0 || now >= deadline) return
  yield* Effect.sleep(50)
  yield* waitInFlight(endpoint, deadline)
})

const wireToCoreCompletion = (request: WireCompletionRequest) => ({
  system: request.system,
  messages: request.messages.map(message => {
    if (message.type !== 'tool-result') return message
    return {
      ...message,
      images: message.images.map(image => ({ mime: image.mime, data: base64Decode(image.data) })),
    }
  }),
  tools: request.tools,
  ...(request.cacheKey === undefined ? {} : { cacheKey: request.cacheKey }),
  ...(request.kind === undefined ? {} : { kind: request.kind }),
})

const usageToWire = (usage: import('../models/index.ts').Usage) => ({
  input: usage.input,
  output: usage.output,
  cacheRead: usage.cacheRead,
  cacheWrite: usage.cacheWrite,
  total: usage.total,
})

const chunkToWire = (chunk: import('../models/index.ts').CompletionChunk) => {
  if (chunk.type === 'text-delta') {
    return { type: 'text-delta', text: chunk.text } satisfies LlmCompletionChunk
  }
  if (chunk.type === 'tool-call-delta') {
    return {
      type: 'tool-call-delta',
      index: chunk.index,
      ...(chunk.id === undefined ? {} : { id: chunk.id }),
      ...(chunk.name === undefined ? {} : { name: chunk.name }),
      argumentsDelta: chunk.argumentsDelta,
    } satisfies LlmCompletionChunk
  }
  const usage = chunk.response.usage === undefined ? undefined : usageToWire(chunk.response.usage)
  return {
    type: 'done',
    response: {
      text: chunk.response.text,
      toolCalls: chunk.response.toolCalls.map(call => ({ ...call })),
      ...(usage === undefined ? {} : { usage }),
    },
  } satisfies LlmCompletionChunk
}

const decisionToWire = (response: import('../models/index.ts').DecisionResponse) => ({
  choice: response.choice,
  probability: response.probability,
  ...(response.usage === undefined ? {} : { usage: usageToWire(response.usage) }),
})

const memoryAttachment = (attachment: import('@blob-1/plugin-protocol').Attachment) => ({
  name: attachment.name,
  content_type: attachment.contentType,
  size: attachment.size,
  url: attachment.url,
})

const memoryQuote = (quote: import('@blob-1/plugin-protocol').Quote) => ({
  message: quote.message,
  author: quote.author,
  text: quote.text,
  attachments: quote.attachments.map(memoryAttachment),
})

const memoryMissed = (missed: import('@blob-1/plugin-protocol').Missed) => ({
  message: missed.message,
  author: missed.author,
  date: missed.date,
  text: missed.text,
  attachments: missed.attachments.map(memoryAttachment),
})

const makeMessengerAdapter = (endpoint: WorkerEndpoint) => {
  const ipc = <A, E extends { readonly message: string }>(effect: Effect.Effect<A, E>) =>
    endpoint.use(effect).pipe(Effect.mapError(error => backend(error.message)))
  return {
    send: outbound => ipc(endpoint.client['messenger.send'](outbound)),
    react: (place, message, reaction, remove) =>
      ipc(endpoint.client['messenger.react']({ place, message, reaction, remove })).pipe(
        Effect.asVoid,
      ),
    renameThread: (place, name) =>
      ipc(endpoint.client['messenger.renameThread']({ place, name })).pipe(Effect.asVoid),
    typing: place => ipc(endpoint.client['messenger.typing']({ place })).pipe(Effect.asVoid),
    direct: person => ipc(endpoint.client['messenger.direct']({ person })),
    resolve: link =>
      ipc(endpoint.client['messenger.resolve']({ link })).pipe(
        Effect.map(reply => reply ?? undefined),
      ),
    resolveThread: place =>
      ipc(endpoint.client['messenger.resolveThread']({ place })).pipe(
        Effect.map(reply => reply ?? undefined),
      ),
    message: (place, id) => ipc(endpoint.client['messenger.message']({ place, message: id })),
    history: (place, before, limit) =>
      ipc(
        endpoint.client['messenger.history']({
          place,
          ...(before === undefined ? {} : { before }),
          limit,
        }),
      ),
    search: (scope, query, limit) =>
      ipc(endpoint.client['messenger.search']({ scope, query, limit })),
    participants: (scope, query) =>
      ipc(
        endpoint.client['messenger.participants']({
          scope,
          ...(query === undefined ? {} : { query }),
        }),
      ),
    channels: (server, query) =>
      ipc(
        endpoint.client['messenger.channels']({
          ...(server === undefined ? {} : { server }),
          ...(query === undefined ? {} : { query }),
        }),
      ),
  } satisfies Messenger
}

const makePluginRuntime = Effect.fn('makePluginRuntime')(function* (config: PluginRuntimeConfig) {
  const store = yield* PluginStore
  const kv = yield* PluginKv
  const secrets = yield* PluginSecrets
  const inbox = yield* AgentInbox
  const sql = yield* SqlClient.SqlClient
  const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const fs = yield* FileSystem.FileSystem
  const pathService = yield* Path.Path
  const messengersOption = yield* Effect.serviceOption(Messengers)
  const pluginChanges = yield* PluginChangeEvents
  const scope = yield* Scope.Scope
  const hostEntrypoint = config.hostEntrypoint ?? PLUGIN_HOST_ENTRYPOINT
  let host: PluginHost = yield* spawnPluginHost(hostEntrypoint).pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, childProcessSpawner),
  )
  let hostStartedAt = yield* Clock.currentTimeMillis
  let hostBackoffMs = HOST_BACKOFF_BASE_MS
  let hostClosing = false
  const fibers = yield* FiberSet.make<void, never>()
  const lifecycle = yield* Semaphore.make(1)
  const hostRecovery = yield* Semaphore.make(1)
  const backupLock = yield* Semaphore.make(1)
  const slots = new Map<string, Slot>()
  const byWorker = new Map<string, WorkerInstance>()
  let nextWorker = 0

  const slotFor = (plugin: string, agentId: string) => {
    const key = slotKey(plugin, agentId)
    const existing = slots.get(key)
    if (existing !== undefined) return existing
    const created: Slot = {
      plugin,
      agentId,
      current: undefined,
      disabled: false,
      crashes: [],
      rollbackVersion: undefined,
      restartGeneration: 0,
      lastError: undefined,
    }
    slots.set(key, created)
    return created
  }

  const publicUrl = sql<{ readonly url: string }>`
      SELECT url FROM public_url WHERE id = 1
    `.pipe(
    Effect.map(rows => rows[0]?.url),
    Effect.mapError(storeError('PluginRuntime.publicUrl')),
    Effect.orElseSucceed(() => undefined),
  )

  const ensureExtracted = Effect.fnUntraced(function* (
    stored: import('./PluginStore.ts').StoredPluginVersion,
  ) {
    const exists = yield* pathExists(
      pluginBundlePath(pathService, config.dataDir, stored.plugin, stored.hash),
    )
    if (exists) return
    yield* extractVersion(
      pluginVersionDir(pathService, config.dataDir, stored.plugin, stored.hash),
      stored.manifest,
      stored.source,
      stored.bundle,
      stored.ui,
    )
  })

  const log = (plugin: string, agentId: string, level: string, text: string) =>
    appendPluginLog(config.dataDir, plugin, agentId, level, text).pipe(Effect.ignore)

  const publishChange = (agentId: string) => pluginChanges.publish(agentId).pipe(Effect.ignore)

  const realPathOrUndefined = Effect.fnUntraced(function* (input: string) {
    return yield* fs.realPath(input).pipe(Effect.orElseSucceed(() => undefined))
  })

  const unregisterMessenger = Effect.fnUntraced(function* (instance: WorkerInstance) {
    if (!instance.messengerRegistered || instance.messenger === undefined) return
    instance.messengerRegistered = false
    if (Option.isSome(messengersOption)) {
      yield* messengersOption.value.unregister(instance.agentId, instance.messenger)
    }
  })

  const waitDrain = Effect.fnUntraced(function* (endpoint: WorkerEndpoint) {
    const now = yield* Clock.currentTimeMillis
    yield* waitInFlight(endpoint, now + DRAIN_TIMEOUT_MS)
  })

  const stopInstance = Effect.fnUntraced(function* (instance: WorkerInstance) {
    if (instance.stopping) return
    instance.stopping = true
    instance.ready = false
    yield* unregisterMessenger(instance)
    yield* waitDrain(instance.endpoint)
    yield* instance.endpoint.stop(STOP_TIMEOUT_MS).pipe(Effect.ignore)
  })

  const removeInstance = (instance: WorkerInstance) => {
    byWorker.delete(instance.key)
    const slot = slotFor(instance.plugin, instance.agentId)
    if (slot.current === instance) slot.current = undefined
  }

  const stopSlotCurrent = Effect.fnUntraced(function* (slot: Slot) {
    const current = slot.current
    if (current === undefined) return
    slot.current = undefined
    yield* stopInstance(current)
  })

  const notifyTerminal = (plugin: string, agentId: string, text: string) =>
    inbox
      .deliver(agentId, {
        origin: 'event',
        meta: { type: 'event', source: 'plugin', name: plugin, for_message: null },
        text,
      })
      .pipe(Effect.ignore)

  const startInstance = Effect.fnUntraced(function* (
    plugin: string,
    agentId: string,
    version: number,
    hash: string,
  ) {
    nextWorker += 1
    const key = `${workerBase(plugin, agentId)}#${nextWorker}`
    const endpoint = yield* openWorkerEndpoint(key, host)
    const readySignal = yield* Deferred.make<void, PluginIpcError>()
    const startedAt = yield* Clock.currentTimeMillis
    const instance: WorkerInstance = {
      key,
      plugin,
      agentId,
      version,
      hash,
      endpoint,
      readySignal,
      tools: [],
      routes: [],
      messenger: undefined,
      messengerRegistered: false,
      ready: false,
      stopping: false,
      startedAt,
    }
    yield* endpoint.serve(makePluginHandlers(instance))
    byWorker.set(key, instance)
    const dataDir = pluginDataDir(pathService, config.dataDir, plugin, agentId)
    yield* ensurePluginDataDir(dataDir)
    yield* endpoint.start(pluginBundlePath(pathService, config.dataDir, plugin, hash), dataDir)
    const becameReady = yield* Deferred.await(readySignal).pipe(
      Effect.as(true),
      Effect.mapError(
        error => new PluginError({ operation: 'PluginRuntime.start', message: error.message }),
      ),
      Effect.timeoutOrElse({
        duration: READY_TIMEOUT_MS,
        orElse: () => Effect.succeed(false),
      }),
    )
    if (!becameReady) {
      yield* endpoint.terminate.pipe(Effect.ignore)
      return yield* new PluginError({
        operation: 'PluginRuntime.start',
        message: `${workerBase(plugin, agentId)} did not send its ready notification`,
      })
    }
    if (byWorker.get(key) !== instance) {
      return yield* new PluginError({
        operation: 'PluginRuntime.start',
        message: `${workerBase(plugin, agentId)} exited before startup completed`,
      })
    }
    instance.ready = true
    slotFor(plugin, agentId).lastError = undefined
    yield* publishChange(agentId)
    const markStable = Effect.gen(function* () {
      yield* Effect.sleep(config.stableAfterMs ?? STABLE_AFTER_MS)
      const slot = slotFor(plugin, agentId)
      if (slot.current === instance && instance.ready && !instance.stopping) {
        slot.rollbackVersion = instance.version
        slot.crashes = []
      }
    })
    yield* FiberSet.run(fibers, markStable)
    const heartbeat: Effect.Effect<void> = Effect.suspend(() => {
      if (instance.stopping) return Effect.void
      return Effect.sleep(15_000).pipe(
        Effect.andThen(
          Effect.gen(function* () {
            if (instance.stopping) return
            const outcome = yield* Effect.result(
              instance.endpoint
                .use(instance.endpoint.client.heartbeat(undefined))
                .pipe(Effect.timeoutOption(10_000)),
            )
            if (Result.isFailure(outcome) || Option.isNone(outcome.success)) {
              yield* log(
                instance.plugin,
                instance.agentId,
                'error',
                'heartbeat timed out or failed; terminating worker',
              )
              yield* instance.endpoint.terminate.pipe(Effect.ignore)
              return
            }
            yield* heartbeat
          }),
        ),
      )
    })
    yield* FiberSet.run(fibers, heartbeat)
    return instance
  })

  const scheduleCrashRestart = Effect.fnUntraced(function* (
    instance: WorkerInstance,
    reason: string,
  ) {
    const slot = slotFor(instance.plugin, instance.agentId)
    if (slot.disabled) return
    slot.restartGeneration += 1
    const generation = slot.restartGeneration
    const now = yield* Clock.currentTimeMillis
    slot.crashes = [
      ...slot.crashes.filter(time => now - time < (config.crashWindowMs ?? CRASH_WINDOW_MS)),
      now,
    ]
    const count = slot.crashes.length
    const work = Effect.gen(function* () {
      if (count >= CRASH_LIMIT) {
        const tail = yield* tailPluginLog(config.dataDir, instance.plugin, instance.agentId)
        const suffix = tail === '' ? '' : `\n\nlast log lines:\n${tail}`
        const rollbackVersion = slot.rollbackVersion
        if (rollbackVersion !== undefined && rollbackVersion < instance.version) {
          yield* store.setCurrentVersion(instance.plugin, rollbackVersion).pipe(Effect.ignore)
          yield* publishChange(instance.agentId)
          yield* notifyTerminal(
            instance.plugin,
            instance.agentId,
            `plugin ${instance.plugin} crashed ${count} times after update to v${instance.version}; rolled back to v${rollbackVersion}. reason: ${reason}${suffix}`,
          )
          slot.crashes = []
          const rollback = yield* store
            .version(instance.plugin, rollbackVersion)
            .pipe(Effect.orElseSucceed(() => undefined))
          const active = slot.current
          if (rollback !== undefined && !(active?.version === rollbackVersion && active.ready)) {
            yield* ensureExtracted(rollback)
            const restarted = yield* startInstance(
              instance.plugin,
              instance.agentId,
              rollbackVersion,
              rollback.hash,
            ).pipe(Effect.result)
            if (restarted._tag === 'Success') {
              slot.current = restarted.success
              if (active !== undefined) yield* FiberSet.run(fibers, stopInstance(active))
            } else yield* log(instance.plugin, instance.agentId, 'error', restarted.failure.message)
          }
          const enabledAgents = yield* store
            .enabledAgents(instance.plugin)
            .pipe(Effect.orElseSucceed(() => []))
          for (const row of enabledAgents) {
            if (row.agentId === instance.agentId) continue
            yield* FiberSet.run(
              fibers,
              lifecycle.withPermit(reloadSlot(instance.plugin, row.agentId).pipe(Effect.ignore)),
            )
          }
        } else {
          slot.disabled = true
          yield* stopSlotCurrent(slot)
          yield* store.setEnabled(instance.plugin, instance.agentId, false).pipe(Effect.ignore)
          yield* publishChange(instance.agentId)
          yield* notifyTerminal(
            instance.plugin,
            instance.agentId,
            `plugin ${instance.plugin} crashed ${count} times and was disabled. reason: ${reason}${suffix}`,
          )
        }
        return
      }
      const delay = Math.min((config.crashBackoffBaseMs ?? 1000) * 2 ** (count - 1), 60_000)
      yield* Effect.sleep(delay)
      const currentVersion = yield* store
        .version(instance.plugin)
        .pipe(Effect.orElseSucceed(() => undefined))
      if (generation !== slot.restartGeneration) return
      if (!slot.disabled && currentVersion !== undefined) {
        yield* ensureExtracted(currentVersion)
        const restarted = yield* startInstance(
          instance.plugin,
          instance.agentId,
          currentVersion.version,
          currentVersion.hash,
        ).pipe(Effect.result)
        if (restarted._tag === 'Success') {
          const previous = slot.current
          slot.current = restarted.success
          if (previous !== undefined && previous !== restarted.success) {
            yield* FiberSet.run(fibers, stopInstance(previous))
          }
        } else yield* log(instance.plugin, instance.agentId, 'error', restarted.failure.message)
      }
    })
    yield* FiberSet.run(
      fibers,
      work.pipe(
        Effect.catch(cause =>
          log(
            instance.plugin,
            instance.agentId,
            'error',
            `crash supervision failed: ${cause.message}`,
          ),
        ),
      ),
    ).pipe(Effect.asVoid)
  })

  const teardownInstance = Effect.fnUntraced(function* (instance: WorkerInstance, reason: string) {
    const intended = instance.stopping
    if (!intended) slotFor(instance.plugin, instance.agentId).lastError = reason
    instance.ready = false
    instance.stopping = true
    yield* Deferred.fail(instance.readySignal, ipcError('worker', reason))
    yield* log(
      instance.plugin,
      instance.agentId,
      intended ? 'info' : 'error',
      `worker exited: ${reason}`,
    )
    yield* instance.endpoint.failAll(reason)
    yield* unregisterMessenger(instance).pipe(Effect.ignore)
    removeInstance(instance)
    if (!intended) yield* publishChange(instance.agentId)
  })

  const crashed = Effect.fnUntraced(function* (instance: WorkerInstance, reason: string) {
    const clean =
      (yield* Clock.currentTimeMillis) - instance.startedAt >=
      (config.stableAfterMs ?? STABLE_AFTER_MS)
    const slot = slotFor(instance.plugin, instance.agentId)
    if (clean) slot.crashes = []
    const restart = !instance.stopping
    yield* teardownInstance(instance, reason)
    if (restart) yield* scheduleCrashRestart(instance, reason)
  })

  const takeHostBackoff = () => {
    const delay = hostBackoffMs
    hostBackoffMs = Math.min(hostBackoffMs * 2, HOST_BACKOFF_MAX_MS)
    return delay
  }

  const restartEnabledWorkers = Effect.gen(function* () {
    const enabled = yield* store.enabledAgents().pipe(Effect.orElseSucceed(() => []))
    yield* Effect.forEach(
      enabled,
      row =>
        lifecycle.withPermit(
          Effect.gen(function* () {
            const slot = slotFor(row.plugin, row.agentId)
            if (slot.disabled || slot.current?.ready === true) return
            yield* startSlot(row.plugin, row.agentId).pipe(
              Effect.catch(cause => log(row.plugin, row.agentId, 'error', cause.message)),
            )
          }),
        ),
      { discard: true },
    )
  })

  const recoverHost = () =>
    hostRecovery.withPermit(
      Effect.gen(function* () {
        if (hostClosing) return
        if ((yield* Clock.currentTimeMillis) - hostStartedAt >= HOST_STABLE_AFTER_MS) {
          hostBackoffMs = HOST_BACKOFF_BASE_MS
        }
        let delay = takeHostBackoff()
        let nextHost: PluginHost | undefined
        while (nextHost === undefined) {
          yield* Effect.sleep(delay)
          if (hostClosing) return
          const spawned = yield* spawnPluginHost(hostEntrypoint).pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, childProcessSpawner),
            Effect.result,
          )
          if (Result.isSuccess(spawned)) {
            nextHost = spawned.success
          } else {
            yield* Effect.logWarning(`plugin host spawn failed: ${spawned.failure.message}`)
            delay = takeHostBackoff()
          }
        }
        if (hostClosing) {
          yield* nextHost.close
          return
        }
        host = nextHost
        hostStartedAt = yield* Clock.currentTimeMillis
        yield* attachHostEvents(nextHost)
        yield* restartEnabledWorkers
      }),
    )

  const hostExited = Effect.fnUntraced(function* (target: PluginHost, code: number | null) {
    if (hostClosing || target !== host) return
    const reason = `plugin host exited with code ${code ?? 'unknown'}`
    const instances = [...byWorker.values()]
    for (const instance of instances) yield* teardownInstance(instance, reason)
    for (const slot of slots.values()) slot.restartGeneration += 1
    yield* recoverHost()
  })

  const startSlot = Effect.fnUntraced(function* (plugin: string, agentId: string) {
    const version = yield* store.version(plugin)
    if (version === undefined) {
      return yield* new PluginError({
        operation: 'PluginRuntime.startSlot',
        message: `unknown plugin ${plugin}`,
      })
    }
    yield* ensureExtracted(version)
    const instance = yield* startInstance(plugin, agentId, version.version, version.hash)
    slotFor(plugin, agentId).current = instance
  })

  const reloadSlot = Effect.fnUntraced(function* (plugin: string, agentId: string, force = false) {
    const slot = slotFor(plugin, agentId)
    const old = slot.current
    const version = yield* store.version(plugin)
    if (version === undefined) {
      return yield* new PluginError({
        operation: 'PluginRuntime.reload',
        message: `unknown plugin ${plugin}`,
      })
    }
    if (!force && old?.version === version.version && old.ready) {
      yield* publishChange(agentId)
      return
    }
    const replacedVersion =
      old !== undefined && old.ready && old.version < version.version ? old.version : undefined
    yield* ensureExtracted(version)
    if (replacedVersion !== undefined) slot.rollbackVersion = replacedVersion
    if (old !== undefined && old.messenger !== undefined) {
      yield* stopInstance(old)
      const next = yield* startInstance(plugin, agentId, version.version, version.hash).pipe(
        Effect.orElseSucceed(() => undefined),
      )
      slot.current = next
      yield* publishChange(agentId)
      return
    }
    const next = yield* startInstance(plugin, agentId, version.version, version.hash).pipe(
      Effect.orElseSucceed(() => undefined),
    )
    if (next === undefined) {
      yield* publishChange(agentId)
      return
    }
    slot.current = next
    if (old !== undefined) {
      yield* FiberSet.run(fibers, stopInstance(old))
    }
    yield* publishChange(agentId)
  })

  const deliverInput = Effect.fnUntraced(function* (agentId: string, input: AgentInput) {
    if (input.kind === 'event') {
      const entry: InboxEntry = {
        origin: 'event',
        meta: {
          type: 'event',
          source: input.source,
          name: input.name,
          for_message: input.for ?? null,
        },
        text: input.text,
      }
      yield* inbox.deliver(agentId, entry)
      return
    }
    if (Option.isSome(messengersOption)) {
      yield* messengersOption.value
        .deliverInbound(agentId, input.messenger, input)
        .pipe(Effect.mapError(error => ipcError('messenger', error.message)))
      return
    }
    const meta: Meta = {
      type: 'message',
      messenger: input.messenger,
      place: input.place,
      message: input.message,
      author: input.author,
      to: 0,
      inline: false,
      unaddressed: !input.addressed,
      location: input.location,
      earlier: input.earlier,
      quote: input.quote === null ? null : memoryQuote(input.quote),
      attachments: input.attachments.map(memoryAttachment),
      missed: input.missed.map(memoryMissed),
      gap_open: false,
    }
    yield* inbox.deliver(agentId, { origin: 'messenger', meta, text: input.text })
  })

  const storeRpcError = (error: { readonly _tag: string; readonly message: string }) =>
    pluginRpcError(error._tag === 'KvConflict' ? 'conflict' : 'store', error.message)

  const makePluginHandlers = (instance: WorkerInstance) =>
    ({
      hello: Effect.fn('hello')(function* (payload: Parameters<PluginRpcHandlers['hello']>[0]) {
        if (payload.protocol !== PROTOCOL_VERSION) {
          return yield* pluginRpcError(
            'protocol',
            `unsupported plugin protocol ${payload.protocol}; expected ${PROTOCOL_VERSION}`,
          )
        }
        const url = yield* publicUrl
        yield* instance.endpoint.client
          .start({
            agent: instance.agentId,
            publicUrl: url ?? null,
            routeBase: `/x/${instance.plugin}/${instance.agentId}`,
            dataDir: pluginDataDir(pathService, config.dataDir, instance.plugin, instance.agentId),
            workspace: config.workspaceForAgent(instance.agentId),
          })
          .pipe(Effect.mapError(error => pluginRpcError('start', error.message)))
        return null
      }),
      'tools.register': payload => {
        instance.tools = payload.tools
        return Effect.succeed(null)
      },
      'http.register': payload => {
        instance.routes = payload.routes
        return Effect.succeed(null)
      },
      'messenger.register': Effect.fn("'messenger.register'")(function* (
        payload: Parameters<PluginRpcHandlers['messenger.register']>[0],
      ) {
        instance.messenger = payload.name
        if (Option.isSome(messengersOption)) {
          yield* messengersOption.value
            .register(instance.agentId, payload.name, makeMessengerAdapter(instance.endpoint))
            .pipe(Effect.mapError(error => pluginRpcError('messenger', error.message)))
          instance.messengerRegistered = true
        }
        return null
      }),
      'llm.complete': payload =>
        Stream.unwrap(
          Effect.gen(function* () {
            const llm = yield* config
              .resolveModel(instance.agentId, payload.role)
              .pipe(Effect.mapError(error => pluginRpcError('model', error.message)))
            return llm.stream(wireToCoreCompletion(payload.request)).pipe(
              Stream.map(chunkToWire),
              Stream.mapError(error => pluginRpcError(error._tag, error.message)),
            )
          }),
        ),
      'decision.decide': payload =>
        config
          .decide(instance.agentId, {
            state: payload.state,
            instructions: payload.instructions,
            criteria: payload.criteria,
          })
          .pipe(
            Effect.map(decisionToWire),
            Effect.mapError(error => pluginRpcError('decision', error.message)),
          ),
      'agent.wake': payload =>
        deliverInput(instance.agentId, payload.input).pipe(
          Effect.mapError(error => pluginRpcError('agent', error.message)),
          Effect.as(null),
        ),
      'agent.steer': payload =>
        deliverInput(instance.agentId, payload.input).pipe(
          Effect.mapError(error => pluginRpcError('agent', error.message)),
          Effect.as(null),
        ),
      'backup.create': () =>
        backupLock
          .withPermit(
            createBackup({
              dataDir: config.dataDir,
              destinationDir: pathService.join(
                pluginDataDir(pathService, config.dataDir, instance.plugin, instance.agentId),
                'backups',
              ),
              appKey: config.appKey,
            }),
          )
          .pipe(Effect.mapError(error => pluginRpcError('backup', error.message))),
      'kv.get': payload =>
        kv.get(instance.plugin, instance.agentId, payload.key).pipe(
          Effect.map(value =>
            Option.isNone(value)
              ? null
              : {
                  key: payload.key,
                  value: asJson(value.value.value),
                  version: value.value.version,
                },
          ),
          Effect.mapError(storeRpcError),
        ),
      'kv.set': payload =>
        kv
          .set(
            instance.plugin,
            instance.agentId,
            payload.key,
            payload.value,
            ...(payload.ifVersion === undefined ? [] : [payload.ifVersion]),
          )
          .pipe(
            Effect.map(version => ({ key: payload.key, value: payload.value, version })),
            Effect.mapError(storeRpcError),
          ),
      'kv.list': payload =>
        kv.list(instance.plugin, instance.agentId, payload.prefix).pipe(
          Effect.map(entries =>
            entries.map(entry => ({
              key: entry.key,
              value: asJson(entry.value),
              version: entry.version,
            })),
          ),
          Effect.mapError(storeRpcError),
        ),
      'kv.delete': payload =>
        kv
          .delete(instance.plugin, instance.agentId, payload.key)
          .pipe(Effect.mapError(storeRpcError), Effect.as(null)),
      'kv.batch': payload => {
        const operations = payload.ops.map(operation =>
          operation.op === 'delete'
            ? { type: 'delete' as const, key: operation.key }
            : {
                type: 'set' as const,
                key: operation.key,
                value: operation.value,
                ...(operation.ifVersion === undefined ? {} : { ifVersion: operation.ifVersion }),
              },
        )
        return kv
          .batch(instance.plugin, instance.agentId, operations)
          .pipe(Effect.mapError(storeRpcError), Effect.as(null))
      },
      'secrets.get': payload =>
        secrets.get(instance.plugin, instance.agentId, payload.name).pipe(
          Effect.map(value => value ?? null),
          Effect.mapError(error => pluginRpcError('secrets', error.message)),
        ),
      'secrets.set': payload =>
        secrets
          .set(instance.plugin, instance.agentId, payload.name, payload.value, { silent: true })
          .pipe(
            Effect.mapError(error => pluginRpcError('secrets', error.message)),
            Effect.as(null),
          ),
      'secrets.delete': payload =>
        secrets.delete(instance.plugin, instance.agentId, payload.name, { silent: true }).pipe(
          Effect.mapError(error => pluginRpcError('secrets', error.message)),
          Effect.as(null),
        ),
      'secrets.list': () =>
        secrets.listNames(instance.plugin, instance.agentId).pipe(
          Effect.map(names => [...names]),
          Effect.mapError(error => pluginRpcError('secrets', error.message)),
        ),
      log: payload => log(instance.plugin, instance.agentId, payload.level, payload.text),
      ready: () => Deferred.succeed(instance.readySignal, undefined).pipe(Effect.asVoid),
    }) satisfies PluginRpcHandlers

  const handleHostEvent = Effect.fn('PluginRuntime.handleHostEvent')(function* (
    target: PluginHost,
    event: HostEvent,
    // oxlint-disable-next-line anti-slop/no-return-type-annotations -- host event handling and host recovery are mutually recursive
  ): Effect.fn.Return<void> {
    if (event.type === 'stderr') {
      yield* Effect.logWarning(`plugin host: ${event.line}`)
      return
    }
    if (event.type === 'exit') {
      yield* hostExited(target, event.code)
      return
    }
    const instance = byWorker.get(event.event.worker)
    if (instance === undefined) return
    const reason = event.event.error ?? `worker ${event.event.reason}`
    yield* crashed(instance, reason)
  })

  const attachHostEvents = (target: PluginHost) =>
    target.events.pipe(
      Stream.runForEach(event => handleHostEvent(target, event)),
      Effect.forkIn(scope),
    )

  yield* attachHostEvents(host)
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      hostClosing = true
      yield* host.close
    }),
  )

  const enabled = yield* store.enabledAgents().pipe(Effect.orElseSucceed(() => []))
  for (const row of enabled) {
    yield* startSlot(row.plugin, row.agentId).pipe(
      Effect.catch(cause => log(row.plugin, row.agentId, 'error', cause.message)),
    )
  }

  const callPluginTool = Effect.fnUntraced(function* (
    instance: WorkerInstance,
    registration: ToolRegistration,
    args: string,
    context: ToolContext,
  ) {
    const parsed = yield* decodeArgs(args).pipe(
      Effect.mapError(
        error => new ToolError({ message: `invalid JSON arguments: ${error.message}` }),
      ),
    )
    const result = yield* instance.endpoint
      .use(
        instance.endpoint.client['tool.call']({
          name: registration.name,
          args: parsed,
          context: { origin: context.origin, scope: context.scope },
        }),
      )
      .pipe(Effect.mapError(error => new ToolError({ message: error.message })))
    return { content: jsonResult([result]) }
  })

  const makeTool = (plugin: string, agentId: string, registration: ToolRegistration) =>
    ({
      spec: {
        name: registration.name,
        description: registration.description,
        inputSchema: stringifyJson(registration.inputSchema),
      },
      scopes: [...registration.scope],
      run: (args, context) => {
        const current = slotFor(plugin, agentId).current
        const currentRegistration =
          current?.ready === true
            ? current.tools.find(
                candidate =>
                  candidate.name === registration.name && candidate.scope.includes(context.scope),
              )
            : undefined
        if (current === undefined || currentRegistration === undefined) {
          return Effect.fail(
            new ToolError({
              message: `plugin tool ${registration.name} is not currently available`,
            }),
          )
        }
        return callPluginTool(current, currentRegistration, args, context)
      },
    }) satisfies Tool

  const service = PluginRuntime.of({
    start: Effect.fn('PluginRuntime.start')(function* (plugin: string, agentId: string) {
      yield* lifecycle.withPermit(
        Effect.gen(function* () {
          const slot = slotFor(plugin, agentId)
          slot.disabled = false
          if (slot.current?.ready === true) return
          yield* startSlot(plugin, agentId).pipe(
            Effect.mapError(error =>
              error._tag === 'PluginError'
                ? error
                : new PluginError({ operation: 'PluginRuntime.start', message: error.message }),
            ),
          )
        }),
      )
    }),
    reload: Effect.fn('PluginRuntime.reload')(function* (plugin: string, agentId: string) {
      yield* lifecycle.withPermit(
        reloadSlot(plugin, agentId, true).pipe(
          Effect.mapError(error =>
            error._tag === 'PluginError'
              ? error
              : new PluginError({ operation: 'PluginRuntime.reload', message: error.message }),
          ),
        ),
      )
    }),
    stop: Effect.fn('PluginRuntime.stop')(function* (plugin: string, agentId: string) {
      yield* lifecycle.withPermit(
        Effect.gen(function* () {
          const slot = slotFor(plugin, agentId)
          slot.disabled = true
          yield* stopSlotCurrent(slot)
          yield* publishChange(agentId)
        }),
      )
    }),
    restartForSecret: Effect.fn('PluginRuntime.restartForSecret')(function* (
      plugin: string,
      agentId: string,
    ) {
      yield* lifecycle
        .withPermit(
          Effect.gen(function* () {
            const slot = slotFor(plugin, agentId)
            if (slot.current === undefined) return
            yield* reloadSlot(plugin, agentId, true)
          }),
        )
        .pipe(Effect.ignore)
    }),
    tools: Effect.fn('PluginRuntime.tools')(function* (context: ToolContext) {
      return yield* Effect.sync(() => {
        const output: Array<Tool> = []
        for (const slot of slots.values()) {
          const current = slot.current
          if (current === undefined || !current.ready || current.agentId !== context.agentId)
            continue
          for (const registration of current.tools) {
            if (registration.scope.includes(context.scope))
              output.push(makeTool(slot.plugin, slot.agentId, registration))
          }
        }
        return output
      })
    }),
    handleHttp: Effect.fn('PluginRuntime.handleHttp')(function* (input: PluginHttpInput) {
      const current = slotFor(input.plugin, input.agent).current
      if (current === undefined || !current.ready) return new Response(null, { status: 404 })
      if (input.wildcard === '__ui.js') {
        if (!input.signedIn) return new Response(null, { status: 401 })
        const url = new URL(input.request.url)
        if (url.searchParams.get('v') !== current.hash) return new Response(null, { status: 404 })
        const uiPath = pluginUiPath(pathService, config.dataDir, input.plugin, current.hash)
        if (!(yield* pathExists(uiPath))) return new Response(null, { status: 404 })
        return new Response(Stream.toReadableStreamWith(fs.stream(uiPath), Context.empty()), {
          headers: {
            'content-type': 'text/javascript; charset=utf-8',
            'cache-control': 'public, max-age=31536000, immutable',
          },
        })
      }
      const path = input.wildcard === '' ? '/' : `/${input.wildcard}`
      const method = input.request.method.toUpperCase()
      let route: HttpRoute | undefined
      let params: Record<string, string> = {}
      for (const candidate of current.routes) {
        if (candidate.method.toUpperCase() !== method) continue
        const matched = matchHttpRoutePath(candidate.path, path)
        if (matched !== undefined) {
          route = candidate
          params = matched
          break
        }
      }
      if (route === undefined) return new Response(null, { status: 404 })
      if (route.auth === 'signed-in' && !input.signedIn) return new Response(null, { status: 401 })
      const maxBody = route.maxBody ?? 1024 * 1024
      const bytes = new Uint8Array(
        yield* Effect.tryPromise({
          try: () => input.request.arrayBuffer(),
          catch: pluginError('PluginRuntime.httpBody'),
        }).pipe(Effect.orElseSucceed(() => new ArrayBuffer(0))),
      )
      if (bytes.length > maxBody) return new Response(null, { status: 413 })
      const url = new URL(input.request.url)
      const httpScope = yield* Scope.make()
      const closeHttpScope = Scope.close(httpScope, Exit.void)
      const stream = current.endpoint.useStream(
        current.endpoint.client['http.request']({
          method,
          path,
          params,
          query: [...url.searchParams.entries()],
          headers: [...input.request.headers.entries()],
          remoteAddr: input.remoteAddr ?? '',
          body: base64Encode(bytes),
        }),
      )
      const peeled = yield* Stream.peel(stream, Sink.head()).pipe(
        Scope.provide(httpScope),
        Effect.timeoutOption(30_000),
        Effect.result,
      )
      if (Result.isFailure(peeled) || Option.isNone(peeled.success)) {
        yield* closeHttpScope
        return new Response(null, { status: 504 })
      }
      const [firstOption, rest] = peeled.success.value
      if (Option.isNone(firstOption)) {
        yield* closeHttpScope
        return new Response(null, { status: 504 })
      }
      const first = firstOption.value
      if (Predicate.isString(first)) {
        yield* closeHttpScope
        return new Response(null, { status: 502 })
      }
      if (first.kind === 'response') {
        yield* closeHttpScope
        return new Response(base64Decode(first.body), {
          status: first.status,
          headers: headersFromPairs(first.headers),
        })
      }
      if (first.kind === 'file') {
        const dataRoot = pluginDataDir(pathService, config.dataDir, input.plugin, input.agent)
        const workspaceRoot = config.workspaceForAgent(input.agent)
        const { dataRootReal, workspaceRootReal, filePath } = yield* Effect.all({
          dataRootReal: realPathOrUndefined(dataRoot),
          workspaceRootReal: realPathOrUndefined(workspaceRoot),
          filePath: realPathOrUndefined(pathService.resolve(dataRoot, first.path)),
        })
        if (filePath === undefined) {
          yield* closeHttpScope
          return new Response(null, { status: 404 })
        }
        if (
          !pathInside(filePath, dataRootReal, pathService.sep) &&
          !pathInside(filePath, workspaceRootReal, pathService.sep)
        ) {
          yield* closeHttpScope
          yield* log(
            input.plugin,
            input.agent,
            'error',
            `refused file reply outside the plugin data dir and workspace: ${first.path}`,
          )
          return new Response(null, { status: 500 })
        }
        yield* closeHttpScope
        const headers = headersFromPairs(first.headers)
        headers.set('content-type', first.contentType)
        return new Response(Stream.toReadableStreamWith(fs.stream(filePath), Context.empty()), {
          headers,
        })
      }
      const bodyStream = rest.pipe(
        Stream.filterMap(chunk =>
          Predicate.isString(chunk) ? Result.succeed(base64Decode(chunk)) : Result.failVoid,
        ),
        Stream.ensuring(closeHttpScope),
      )
      return new Response(Stream.toReadableStreamWith(bodyStream, Context.empty()), {
        status: first.status,
        headers: headersFromPairs(first.headers),
      })
    }),
    statuses: Effect.fn('PluginRuntime.statuses')(function* (agentId?: string) {
      return yield* Effect.sync(() => {
        const output: Array<PluginRuntimeStatus> = []
        for (const slot of slots.values()) {
          if (agentId !== undefined && slot.agentId !== agentId) continue
          const current = slot.current
          if (current !== undefined) {
            output.push({
              plugin: slot.plugin,
              agentId: slot.agentId,
              version: current.version,
              status: current.ready ? 'running' : current.stopping ? 'stopped' : 'starting',
              error: slot.lastError ?? null,
              instance: current.key,
            })
            continue
          }
          const starting = [...byWorker.values()].some(
            instance =>
              instance.plugin === slot.plugin &&
              instance.agentId === slot.agentId &&
              !instance.stopping,
          )
          output.push({
            plugin: slot.plugin,
            agentId: slot.agentId,
            version: null,
            status: starting
              ? 'starting'
              : slot.disabled
                ? 'stopped'
                : slot.lastError === undefined
                  ? 'stopped'
                  : 'error',
            error: slot.lastError ?? null,
            instance: null,
          })
        }
        return output
      })
    }),
  })

  return service
})
