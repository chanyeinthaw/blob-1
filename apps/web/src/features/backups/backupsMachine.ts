import { Api } from '@blob-1/client/api'
import { BackupObject, BackupsPayload } from '@blob-1/contracts'
import { Machine } from '@typeonce/effect-machine'
import { Effect, Schema } from 'effect'

import { Notify } from '~/lib/notify'

const S3SaveInput = Schema.Struct({
  enabled: Schema.Boolean,
  endpoint: Schema.String,
  region: Schema.String,
  bucket: Schema.String,
  prefix: Schema.String,
  accessKeyId: Schema.String,
  secretAccessKey: Schema.optional(Schema.String),
  pathStyle: Schema.Boolean,
  every: Schema.Finite,
  keep: Schema.Finite,
})
type S3SaveInput = typeof S3SaveInput.Type

const RekeyInput = Schema.Struct({
  currentKey: Schema.String,
  newKey: Schema.String,
})
type RekeyInput = typeof RekeyInput.Type

const PasswordInput = Schema.Struct({
  currentPassword: Schema.String,
  newPassword: Schema.String,
})
type PasswordInput = typeof PasswordInput.Type

const fetchBackups = Effect.gen(function* () {
  const api = yield* Api
  return yield* api.request('backups.get', {}).pipe(Effect.orElseSucceed(() => null))
})

const saveS3Config = Effect.fn('Backups.saveS3')(function* (input: S3SaveInput) {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api.request('backups.set', input).pipe(
    Effect.tap(() => notify.success('Backup settings saved')),
    Effect.flatMap(() => api.request('backups.get', {})),
    Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))),
  )
})

const runBackupNow = Effect.gen(function* () {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api.request('backups.run', {}).pipe(
    Effect.tap(res => notify.success(`Uploaded ${res.key} (${res.size.toLocaleString()} bytes)`)),
    Effect.flatMap(() => api.request('backups.get', {})),
    Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))),
  )
})

const disableS3Config = Effect.gen(function* () {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api.request('backups.disable', {}).pipe(
    Effect.tap(() => notify.success('S3 backup config cleared')),
    Effect.flatMap(() => api.request('backups.get', {})),
    Effect.catch(error => notify.error(error.message).pipe(Effect.as(null))),
  )
})

const listRemoteBackups = Effect.gen(function* () {
  const api = yield* Api
  return yield* api.request('backups.list', {})
})

const runRekey = Effect.fn('Backups.rekey')(function* (input: RekeyInput) {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api.request('security.rekey', input).pipe(
    Effect.tap(res => notify.success(`Re-encrypted ${res.reencryptedRows} secret value(s)`)),
    Effect.as(true),
    Effect.catch(error => notify.error(error.message).pipe(Effect.as(false))),
  )
})

const runSetPassword = Effect.fn('Backups.setPassword')(function* (input: PasswordInput) {
  const api = yield* Api
  const notify = yield* Notify
  return yield* api.request('security.setPassword', input).pipe(
    Effect.tap(() => notify.success('Dashboard password updated')),
    Effect.as(true),
    Effect.catch(error => notify.error(error.message).pipe(Effect.as(false))),
  )
})

export const BackupsInput = BackupsPayload
export type BackupsInput = typeof BackupsInput.Type

export const BackupsStates = Machine.state({
  type: 'parallel',
  fields: {
    data: BackupsPayload,
    remoteBackups: Schema.Array(BackupObject),
    remoteLoaded: Schema.Boolean,
    remoteError: Schema.NullOr(Schema.String),
    s3SaveSeq: Schema.Finite,
    rekeySeq: Schema.Finite,
    passwordSeq: Schema.Finite,
  },
  states: {
    Sync: {
      states: {
        Idle: {},
        Refreshing: {},
      },
    },
    S3: {
      states: {
        Idle: {},
        Saving: { fields: { payload: S3SaveInput } },
        Running: {},
        Disabling: {},
      },
    },
    RemoteList: {
      states: {
        Idle: {},
        Loading: {},
      },
    },
    Rekey: {
      states: {
        Idle: {},
        Working: { fields: { payload: RekeyInput } },
      },
    },
    Password: {
      states: {
        Idle: {},
        Working: { fields: { payload: PasswordInput } },
      },
    },
  },
})

export const BackupsEvents = Machine.events({
  Refresh: {},
  SaveS3: { payload: S3SaveInput },
  DisableS3: {},
  RunNow: {},
  LoadRemote: {},
  Rekey: { currentKey: Schema.String, newKey: Schema.String },
  SetPassword: { currentPassword: Schema.String, newPassword: Schema.String },
})

/** Coordinates S3 backup config, manual backup runs, remote listing, live rekey, and password rotation. */
export const BackupsMachine = Machine.make({
  id: 'Backups',
  root: BackupsStates,
  events: BackupsEvents,
  input: BackupsInput,
  effects: {
    fetchBackups,
    saveS3Config,
    disableS3Config,
    runBackupNow,
    listRemoteBackups,
    runRekey,
    runSetPassword,
  },
}).handle({
  root: ({ input }) => ({
    data: input,
    remoteBackups: [],
    remoteLoaded: false,
    remoteError: null,
    s3SaveSeq: 0,
    rekeySeq: 0,
    passwordSeq: 0,
  }),
  states: {
    Sync: {
      initial: { target: 'Sync.Idle' },
      states: {
        Idle: {
          on: { Refresh: { target: 'Sync.Refreshing' } },
        },
        Refreshing: {
          invoke: {
            src: 'fetchBackups',
            onDone: {
              target: 'Sync.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: output === null ? root : { ...root, data: output },
              }),
            },
          },
        },
      },
    },
    S3: {
      initial: { target: 'S3.Idle' },
      states: {
        Idle: {
          on: {
            SaveS3: {
              target: 'S3.Saving',
              data: ({ event }) => ({ payload: event.payload }),
            },
            DisableS3: { target: 'S3.Disabling' },
            RunNow: { target: 'S3.Running' },
          },
        },
        Saving: {
          invoke: {
            src: 'saveS3Config',
            input: ({ state }) => state.payload,
            onDone: {
              target: 'S3.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update:
                  output === null ? root : { ...root, data: output, s3SaveSeq: root.s3SaveSeq + 1 },
              }),
            },
          },
        },
        Disabling: {
          invoke: {
            src: 'disableS3Config',
            onDone: {
              target: 'S3.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update:
                  output === null
                    ? root
                    : {
                        ...root,
                        data: output,
                        remoteBackups: [],
                        remoteLoaded: false,
                        remoteError: null,
                        s3SaveSeq: root.s3SaveSeq + 1,
                      },
              }),
            },
          },
        },
        Running: {
          invoke: {
            src: 'runBackupNow',
            onDone: {
              target: 'S3.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: output === null ? root : { ...root, data: output },
              }),
            },
          },
        },
      },
    },
    RemoteList: {
      initial: { target: 'RemoteList.Idle' },
      states: {
        Idle: {
          on: {
            LoadRemote: { target: 'RemoteList.Loading' },
          },
        },
        Loading: {
          invoke: {
            src: 'listRemoteBackups',
            onDone: {
              target: 'RemoteList.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: {
                  ...root,
                  remoteBackups: output.objects,
                  remoteLoaded: true,
                  remoteError: null,
                },
              }),
            },
            onFailure: {
              target: 'RemoteList.Idle',
              update: 'root',
              data: ({ root, error }) => ({
                target: undefined,
                update: { ...root, remoteLoaded: true, remoteError: error.message },
              }),
            },
          },
        },
      },
    },
    Rekey: {
      initial: { target: 'Rekey.Idle' },
      states: {
        Idle: {
          on: {
            Rekey: {
              target: 'Rekey.Working',
              data: ({ event }) => ({
                payload: { currentKey: event.currentKey, newKey: event.newKey },
              }),
            },
          },
        },
        Working: {
          invoke: {
            src: 'runRekey',
            input: ({ state }) => state.payload,
            onDone: {
              target: 'Rekey.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: output ? { ...root, rekeySeq: root.rekeySeq + 1 } : root,
              }),
            },
          },
        },
      },
    },
    Password: {
      initial: { target: 'Password.Idle' },
      states: {
        Idle: {
          on: {
            SetPassword: {
              target: 'Password.Working',
              data: ({ event }) => ({
                payload: {
                  currentPassword: event.currentPassword,
                  newPassword: event.newPassword,
                },
              }),
            },
          },
        },
        Working: {
          invoke: {
            src: 'runSetPassword',
            input: ({ state }) => state.payload,
            onDone: {
              target: 'Password.Idle',
              update: 'root',
              data: ({ root, output }) => ({
                target: undefined,
                update: output ? { ...root, passwordSeq: root.passwordSeq + 1 } : root,
              }),
            },
          },
        },
      },
    },
  },
})
