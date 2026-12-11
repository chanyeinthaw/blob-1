import { Effect, FileSystem, Schema } from 'effect'

export class UpdateError extends Schema.TaggedError<UpdateError, { readonly brand: unique symbol }>()(
  'UpdateError',
  {
    operation: Schema.String,
    message: Schema.String,
  },
) {}

export const updateError = (message: string, operation = 'update') =>
  Effect.fail(new UpdateError({ operation, message }))

export const makeUpdateError = (message: string, operation = 'update') =>
  new UpdateError({ operation, message })

export const updateErrorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

export const ioError =
  (op: string) =>
  <A, E extends { readonly message: string }, R>(
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, UpdateError, R> =>
    effect.pipe(Effect.mapError(error => makeUpdateError(`${op}: ${error.message}`)))

export const runtimeDir = (dataDir: string) => `${dataDir}/runtime`
export const versionsDir = (dataDir: string) => `${runtimeDir(dataDir)}/versions`
export const versionDir = (dataDir: string, version: string) => `${versionsDir(dataDir)}/${version}`
export const versionBinary = (dataDir: string, version: string) =>
  `${versionDir(dataDir, version)}/blob-1`
export const installCompletePath = (dataDir: string, version: string) =>
  `${versionDir(dataDir, version)}/.install-complete`
export const stateFilePath = (dataDir: string) => `${runtimeDir(dataDir)}/service-state.json`
export const launchersFilePath = (dataDir: string) => `${runtimeDir(dataDir)}/launchers`
export const queuedUpdatePath = (dataDir: string) => `${runtimeDir(dataDir)}/queued-update.json`
export const launcherSocketPath = (dataDir: string) => `${dataDir}/.launcher.sock`
export const backupDir = (dataDir: string, updateId: string) =>
  `${runtimeDir(dataDir)}/db-backup/${updateId}`

const UpdateRecord = Schema.Struct({
  id: Schema.String,
  fromVersion: Schema.String,
  targetVersion: Schema.String,
  status: Schema.Literals(['pending', 'trialling', 'committed', 'rolled-back', 'failed']),
  reason: Schema.optional(Schema.String),
})

export type UpdateRecord = typeof UpdateRecord.Type

export const ServiceState = Schema.Struct({
  protocol: Schema.Literal(1),
  activeVersion: Schema.String,
  update: Schema.optional(UpdateRecord),
})

export type ServiceState = typeof ServiceState.Type

const ServiceStateJson = Schema.fromJsonString(ServiceState)

export const serializeState = (state: ServiceState) => Schema.encodeSync(ServiceStateJson)(state)

export const loadState = Effect.fnUntraced(function* (
  dataDir: string,
): Effect.fn.Return<ServiceState | undefined, never, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs
    .readFileString(stateFilePath(dataDir))
    .pipe(Effect.orElseSucceed(() => undefined))
  if (text === undefined) return undefined
  return yield* Schema.decodeEffect(ServiceStateJson)(text).pipe(
    Effect.orElseSucceed(() => undefined),
  )
})

export const saveState = Effect.fnUntraced(function* (
  dataDir: string,
  state: ServiceState,
): Effect.fn.Return<void, UpdateError, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem
  yield* ioError('create runtime dir')(fs.makeDirectory(runtimeDir(dataDir), { recursive: true }))
  const serialized = yield* Effect.try({
    try: () => serializeState(state),
    catch: () => makeUpdateError('could not serialize service state'),
  })
  yield* ioError('write service state')(
    fs.writeFileString(stateFilePath(dataDir), `${serialized}\n`),
  )
})

export const installedVersion = Effect.fnUntraced(function* (
  dataDir: string,
  version: string,
): Effect.fn.Return<boolean, never, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem
  return yield* fs
    .exists(installCompletePath(dataDir, version))
    .pipe(Effect.orElseSucceed(() => false))
})
