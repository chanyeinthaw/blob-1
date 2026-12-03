import { Api } from '@blob-1/client/api'
import { BackupEntry, BackupState } from '@blob-1/contracts'
import { Machine } from '@typeonce/effect-machine'
import { Effect, Schedule, Schema } from 'effect'
import { toast } from 'sonner'

import { Notify } from '~/lib/notify'

const SaveDraft = Schema.Struct({
  enabled: Schema.Boolean,
  endpoint: Schema.String,
  region: Schema.String,
  bucket: Schema.String,
  prefix: Schema.String,
  accessKeyId: Schema.String,
  secretAccessKey: Schema.NullOr(Schema.String),
  pathStyle: Schema.Boolean,
  every: Schema.Finite,
  keep: Schema.Finite,
})
type SaveDraft = typeof SaveDraft.Type

const fetchState = Effect.gen(function* () {
  const api = yield* Api
  return yield* api.request('backup.get', {}).pipe(Effect.orElseSucceed(() => null))
})

type BackupsListResult =
  | { readonly ok: true; readonly backups: ReadonlyArray<BackupEntry> }
  | { readonly ok: false; readonly error: string }

const fetchBackups = Effect.gen(function* () {
  const api = yield* Api
  return yield* api.request('backup.list', {}).pipe(
    Effect.map((reply): BackupsListResult => ({ ok: true, backups: reply.backups })),
    Effect.catch((error): Effect.Effect<BackupsListResult> =>
      Effect.succeed({ ok: false, error: error.message || 'Could not load backups' }),
    ),
  )
})

const saveConfig = Effect.fn('Backups.saveConfig')(function* (draft: SaveDraft) {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api
    .request('backup.save', draft)
    .pipe(Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))))
})

const destinationKey = (config: BackupState['config']) =>
  config === null
    ? ''
    : JSON.stringify([
        config.endpoint,
        config.region,
        config.bucket,
        config.prefix.replace(/^\/+|\/+$/g, ''),
        config.pathStyle,
      ])

const clearConfig = Effect.gen(function* () {
  const api = yield* Api
  const notify = yield* Notify
  const state = yield* api
    .request('backup.clear', {})
    .pipe(Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))))
  if (state === null) return null
  const list: BackupsListResult = { ok: true, backups: [] }
  return { state, list }
})

const testConnection = Effect.gen(function* () {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api.request('backup.test', {}).pipe(
    Effect.tap(() => Effect.sync(() => toast.success('Connection OK'))),
    Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))),
  )
})

/** Reports a finished run once: an error toast on failure, a success toast otherwise. */
const reportRunOutcome = Effect.fn('Backups.reportRunOutcome')(function* (
  lastError: string | null,
) {
  const notify = yield* Notify
  if (lastError === null) {
    yield* Effect.sync(() => toast.success('Backup complete'))
  } else {
    yield* notify.error(lastError)
  }
})

const runBackup = Effect.gen(function* () {
  const api = yield* Api
  const notify = yield* Notify
  const state = yield* api
    .request('backup.run', {})
    .pipe(Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))))
  if (state === null) return null
  // `backup.run` starts the backup in the background; Sync.Polling takes over,
  // refreshes the list, and reports the outcome once `running` clears.
  if (state.running) return { state, list: null }
  if (state.lastError !== null || state.lastBackupAt !== null) {
    yield* reportRunOutcome(state.lastError)
  }
  return { state, list: yield* fetchBackups }
})

/** Polls `backup.get` until the server reports the run finished, then refreshes the backup list. */
const pollBackup = Effect.gen(function* () {
  const api = yield* Api
  const state = yield* Effect.sleep('1500 millis').pipe(
    Effect.andThen(api.request('backup.get', {})),
    Effect.retry(Schedule.spaced('1500 millis')),
    Effect.repeat({ until: next => !next.running }),
  )
  const list = state.config === null ? null : yield* fetchBackups
  return { state, list }
})

export const BackupsInput = BackupState
export type BackupsInput = typeof BackupsInput.Type

export const BackupsStates = Machine.state({
  type: 'parallel',
  fields: {
    data: BackupState,
    backups: Schema.Array(BackupEntry),
    listLoaded: Schema.Boolean,
    listError: Schema.NullOr(Schema.String),
    mutationSeq: Schema.Finite,
  },
  states: {
    Sync: {
      states: {
        Idle: {},
        Refreshing: { fields: { mutationSeq: Schema.Finite } },
        Polling: { fields: { mutationSeq: Schema.Finite, destinationKey: Schema.String } },
        Reporting: { fields: { lastError: Schema.NullOr(Schema.String) } },
      },
    },
    List: {
      states: {
        Idle: {},
        Loading: { fields: { destinationKey: Schema.String } },
      },
    },
    Action: {
      states: {
        Idle: {},
        Saving: { fields: { draft: SaveDraft } },
        Clearing: {},
        Testing: {},
        Running: {},
      },
    },
  },
})

export const BackupsEvents = Machine.events({
  Refresh: {},
  RefreshList: {},
  Save: { draft: SaveDraft },
  Clear: {},
  Test: {},
  Run: {},
})

type Root = {
  readonly data: BackupState
  readonly backups: ReadonlyArray<BackupEntry>
  readonly listLoaded: boolean
  readonly listError: string | null
  readonly mutationSeq: number
}

const applyListResult = (root: Root, list: BackupsListResult | null) => {
  if (list === null) {
    return { backups: root.backups, listLoaded: root.listLoaded, listError: root.listError }
  }
  if (list.ok) return { backups: list.backups, listLoaded: true, listError: null }
  return { backups: [], listLoaded: false, listError: list.error }
}

/** Merges a whole-state reply into root; `null` (a notified failure) keeps the current state. */
const mergeState = (root: Root, output: BackupState | null) => {
  if (output === null) return { ...root, mutationSeq: root.mutationSeq + 1 }
  const destinationChanged = destinationKey(output.config) !== destinationKey(root.data.config)
  return {
    ...root,
    data: output,
    backups: destinationChanged ? [] : root.backups,
    listLoaded: destinationChanged ? false : root.listLoaded,
    listError: destinationChanged ? null : root.listError,
    mutationSeq: root.mutationSeq + 1,
  }
}

/** Merges a mutation reply that also carries a refreshed backup list. */
const mergeRun = (
  root: Root,
  output: {
    readonly state: BackupState
    readonly list: BackupsListResult | null
  } | null,
) => {
  if (output === null) return { ...root, mutationSeq: root.mutationSeq + 1 }
  const destinationChanged =
    destinationKey(output.state.config) !== destinationKey(root.data.config)
  const base: Root = destinationChanged
    ? { ...root, backups: [], listLoaded: false, listError: null }
    : root
  const listFields = applyListResult(base, output.list)
  return {
    ...root,
    data: output.state,
    ...listFields,
    mutationSeq: root.mutationSeq + 1,
  }
}

/** Manages the backups page: config save/clear, connection test, manual runs, and the backup list. */
export const BackupsMachine = Machine.make({
  id: 'Backups',
  root: BackupsStates,
  events: BackupsEvents,
  input: BackupsInput,
  effects: {
    fetchState,
    fetchBackups,
    saveConfig,
    clearConfig,
    testConnection,
    runBackup,
    pollBackup,
    reportRunOutcome,
  },
  branches: {
    synced: {
      idle: { target: 'Sync.Idle', update: 'root' },
      polling: { target: 'Sync.Polling', update: 'root' },
    },
    polled: {
      idle: { target: 'Sync.Idle', update: 'root' },
      reporting: { target: 'Sync.Reporting', update: 'root' },
    },
  },
}).handle({
  root: ({ input }) => ({
    data: input,
    backups: [],
    listLoaded: false,
    listError: null,
    mutationSeq: 0,
  }),
  states: {
    Sync: {
      initial: { target: 'Sync.Idle' },
      states: {
        Idle: {
          always: {
            target: 'Sync.Polling',
            guard: ({ root }) => root.data.running,
            data: ({ root }) => ({
              mutationSeq: root.mutationSeq,
              destinationKey: destinationKey(root.data.config),
            }),
          },
          on: {
            Refresh: {
              target: 'Sync.Refreshing',
              data: ({ root }) => ({ mutationSeq: root.mutationSeq }),
            },
          },
        },
        Refreshing: {
          invoke: {
            src: 'fetchState',
            onDone: {
              branches: 'synced',
              resolve: ({ root, state, output, select }) => {
                let next = root
                if (output !== null && state.mutationSeq === root.mutationSeq) {
                  const destinationChanged =
                    destinationKey(output.config) !== destinationKey(root.data.config)
                  next = {
                    ...root,
                    data: output,
                    backups: destinationChanged ? [] : root.backups,
                    listLoaded: destinationChanged ? false : root.listLoaded,
                    listError: destinationChanged ? null : root.listError,
                  }
                }
                // Poll whenever a run was or is in progress so a refresh that
                // lands just after completion still drains the outcome.
                return root.data.running || next.data.running
                  ? select.polling({
                      data: {
                        mutationSeq: next.mutationSeq,
                        destinationKey: destinationKey(next.data.config),
                      },
                      update: { data: next },
                    })
                  : select.idle({ update: { data: next } })
              },
            },
          },
        },
        Polling: {
          invoke: {
            src: 'pollBackup',
            onDone: {
              branches: 'polled',
              resolve: ({ root, state, output, select }) => {
                if (state.mutationSeq !== root.mutationSeq) {
                  return select.idle({ update: { data: root } })
                }
                const sameDestination =
                  output.state.config !== null &&
                  destinationKey(output.state.config) === state.destinationKey
                if (!sameDestination) {
                  // Another session cleared or retargeted backups mid-run: apply
                  // the returned status so polling stops and reset the list,
                  // without emitting a completion toast for the old destination.
                  const next: Root = {
                    ...root,
                    data: output.state,
                    backups: [],
                    listLoaded: false,
                    listError: null,
                    mutationSeq: root.mutationSeq + 1,
                  }
                  return select.idle({ update: { data: next } })
                }
                const next = mergeRun(root, output)
                const hasOutcome =
                  output.state.lastError !== null || output.state.lastBackupAt !== null
                return hasOutcome
                  ? select.reporting({
                      data: { lastError: output.state.lastError },
                      update: { data: next },
                    })
                  : select.idle({ update: { data: next } })
              },
            },
            onFailure: { target: 'Sync.Idle' },
          },
          on: {
            Refresh: {
              target: 'Sync.Refreshing',
              data: ({ root }) => ({ mutationSeq: root.mutationSeq }),
            },
          },
        },
        Reporting: {
          invoke: {
            src: 'reportRunOutcome',
            input: ({ state }) => state.lastError,
            onDone: { target: 'Sync.Idle' },
          },
        },
      },
    },
    List: {
      initial: { target: 'List.Idle' },
      states: {
        Idle: {
          on: {
            RefreshList: {
              target: 'List.Loading',
              data: ({ root }) => ({ destinationKey: destinationKey(root.data.config) }),
            },
          },
        },
        Loading: {
          invoke: {
            src: 'fetchBackups',
            onDone: {
              target: 'List.Idle',
              update: 'root',
              data: ({ root, state, output }) => ({
                target: undefined,
                update:
                  state.destinationKey !== destinationKey(root.data.config)
                    ? root
                    : { ...root, ...applyListResult(root, output) },
              }),
            },
          },
          on: {
            RefreshList: {
              target: 'List.Loading',
              reenter: true,
              data: ({ root }) => ({ destinationKey: destinationKey(root.data.config) }),
            },
          },
        },
      },
    },
    Action: {
      initial: { target: 'Action.Idle' },
      states: {
        Idle: {
          on: {
            Save: {
              target: 'Action.Saving',
              update: 'root',
              data: ({ root, event }) => ({
                target: { draft: event.draft },
                update: { ...root, mutationSeq: root.mutationSeq + 1 },
              }),
            },
            Clear: {
              target: 'Action.Clearing',
              update: 'root',
              data: ({ root }) => ({
                target: undefined,
                update: { ...root, mutationSeq: root.mutationSeq + 1 },
              }),
            },
            Test: { target: 'Action.Testing' },
            Run: {
              target: 'Action.Running',
              update: 'root',
              data: ({ root }) => ({
                target: undefined,
                update: { ...root, mutationSeq: root.mutationSeq + 1 },
              }),
            },
          },
        },
        Saving: {
          invoke: {
            src: 'saveConfig',
            input: ({ state }) => state.draft,
            onDone: {
              target: 'Action.Idle',
              update: 'root',
              data: ({ root, output }) => ({ target: undefined, update: mergeState(root, output) }),
            },
          },
        },
        Clearing: {
          invoke: {
            src: 'clearConfig',
            onDone: {
              target: 'Action.Idle',
              update: 'root',
              data: ({ root, output }) => ({ target: undefined, update: mergeRun(root, output) }),
            },
          },
        },
        Testing: {
          invoke: {
            src: 'testConnection',
            onDone: { target: 'Action.Idle' },
          },
        },
        Running: {
          invoke: {
            src: 'runBackup',
            onDone: {
              target: 'Action.Idle',
              update: 'root',
              data: ({ root, output }) => ({ target: undefined, update: mergeRun(root, output) }),
            },
          },
        },
      },
    },
  },
})
