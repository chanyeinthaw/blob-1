import { Api } from '@blob-1/client/api'
import { BackupObject, BackupsPayload } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { DownloadIcon, KeyRoundIcon, ListIcon, PlayIcon, RefreshCwIcon } from '~/components/icons'
import { EmptyLine, FieldRow, Page, PageError, Section } from '~/components/layout/Page'
import { SettingsSkeleton } from '~/components/layout/Skeleton'
import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
import { Select } from '~/components/ui/Select'
import { Switch } from '~/components/ui/Switch'
import { buttonClass, inputClass } from '~/components/ui/styles'
import {
  BackupRemoteListQuery,
  BackupsQuery,
  InvalidateQueries,
  queryErrorMessage,
  queryValue,
} from '~/lib/queries'
import type { DisplayableError } from '~/lib/runtime'
import { CopyFilesRow } from './CopyFilesRow'

const INTERVAL_OPTIONS = [
  { value: '21600', label: 'Every 6 hours' },
  { value: '43200', label: 'Every 12 hours' },
  { value: '86400', label: 'Daily' },
  { value: '604800', label: 'Weekly' },
]

function generateKey(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`
  const units = ['KiB', 'MiB', 'GiB', 'TiB'] as const
  let value = size / 1024
  let unit: string = units[0]
  for (const next of units.slice(1)) {
    if (value < 1024) break
    value /= 1024
    unit = next
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${unit}`
}

function formatDateTime(value: Date): string {
  return Number.isNaN(value.getTime())
    ? '—'
    : value.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

const S3FormSchema = Schema.Struct({
  enabled: Schema.Boolean,
  endpoint: Schema.String,
  region: Schema.String,
  bucket: Schema.String,
  prefix: Schema.String,
  accessKeyId: Schema.String,
  secretAccessKey: Schema.String,
  pathStyle: Schema.Boolean,
  everySeconds: Schema.String,
  keep: Schema.String,
})

function formFromConfig(cfg: BackupsPayload['config']) {
  if (!cfg) {
    return {
      enabled: true,
      endpoint: '',
      region: 'auto',
      bucket: '',
      prefix: 'blob-1',
      accessKeyId: '',
      secretAccessKey: '',
      pathStyle: false,
      everySeconds: '86400',
      keep: '14',
    }
  }
  return {
    enabled: cfg.enabled,
    endpoint: cfg.endpoint,
    region: cfg.region,
    bucket: cfg.bucket,
    prefix: cfg.prefix,
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: '',
    pathStyle: cfg.pathStyle,
    everySeconds: String(cfg.every),
    keep: String(cfg.keep),
  }
}

const BackupsMessage = UiSchema.TaggedEnum({
  RefreshRequested: {},
  UpdatedS3Field: {
    field: Schema.Literals([
      'endpoint',
      'region',
      'bucket',
      'prefix',
      'accessKeyId',
      'secretAccessKey',
      'everySeconds',
      'keep',
    ]),
    value: Schema.String,
  },
  UpdatedS3Bool: {
    field: Schema.Literals(['enabled', 'pathStyle']),
    value: Schema.Boolean,
  },
  SubmittedS3: {},
  S3Done: { ok: Schema.Boolean, cleared: Schema.optional(Schema.Boolean) },
  ClickedRunNow: {},
  ConfirmedClearS3: {},
  ClickedLoadRemote: {},
  UpdatedRekeyCurrent: { value: Schema.String },
  UpdatedRekeyNew: { value: Schema.String },
  ClickedGenerateKey: {},
  SubmittedRekey: {},
  RekeyDone: { ok: Schema.Boolean },
  UpdatedPwCurrent: { value: Schema.String },
  UpdatedPwNew: { value: Schema.String },
  SubmittedPassword: {},
  PasswordDone: { ok: Schema.Boolean },
})

export class SaveS3Backup extends Command.Service<SaveS3Backup>()('backups/SaveS3', {
  args: {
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
  },
  success: BackupsMessage,
  invalidates: () => [BackupsQuery, BackupRemoteListQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return payload =>
        api.request('backups.set', payload).pipe(
          Effect.match({
            onSuccess: () => BackupsMessage.S3Done({ ok: true }),
            onFailure: () => BackupsMessage.S3Done({ ok: false }),
          }),
        )
    }),
  )
}

export class RunBackupNow extends Command.Service<RunBackupNow>()('backups/RunNow', {
  success: BackupsMessage,
  invalidates: () => [BackupsQuery, BackupRemoteListQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return () =>
        api.request('backups.run', {}).pipe(
          Effect.match({
            onSuccess: () => BackupsMessage.S3Done({ ok: true }),
            onFailure: () => BackupsMessage.S3Done({ ok: false }),
          }),
        )
    }),
  )
}

export class DisableS3Backup extends Command.Service<DisableS3Backup>()('backups/DisableS3', {
  success: BackupsMessage,
  invalidates: () => [BackupsQuery, BackupRemoteListQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return () =>
        api.request('backups.disable', {}).pipe(
          Effect.match({
            onSuccess: () => BackupsMessage.S3Done({ ok: true, cleared: true }),
            onFailure: () => BackupsMessage.S3Done({ ok: false }),
          }),
        )
    }),
  )
}

export class RekeyDatabase extends Command.Service<RekeyDatabase>()('backups/Rekey', {
  args: { currentKey: Schema.String, newKey: Schema.String },
  success: BackupsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return input =>
        api.request('security.rekey', input).pipe(
          Effect.match({
            onSuccess: () => BackupsMessage.RekeyDone({ ok: true }),
            onFailure: () => BackupsMessage.RekeyDone({ ok: false }),
          }),
        )
    }),
  )
}

export class UpdateDashboardPassword extends Command.Service<UpdateDashboardPassword>()(
  'backups/SetPassword',
  {
    args: { currentPassword: Schema.String, newPassword: Schema.String },
    success: BackupsMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return input =>
        api.request('security.setPassword', input).pipe(
          Effect.match({
            onSuccess: () => BackupsMessage.PasswordDone({ ok: true }),
            onFailure: () => BackupsMessage.PasswordDone({ ok: false }),
          }),
        )
    }),
  )
}

export const BackupsPage = Html.component({
  name: 'BackupsPage',
  model: Schema.Struct({
    s3Form: Schema.NullOr(S3FormSchema),
    s3Action: Schema.Literals(['idle', 'saving', 'running', 'disabling']),
    remoteRequested: Schema.Boolean,
    rekeyCurrent: Schema.String,
    rekeyNew: Schema.String,
    rekeyWorking: Schema.Boolean,
    pwCurrent: Schema.String,
    pwNew: Schema.String,
    pwWorking: Schema.Boolean,
  }),
  message: BackupsMessage,
  queries: {
    backups: {
      query: BackupsQuery,
      args: () => ({}),
    },
    remote: {
      query: BackupRemoteListQuery,
      args: ({ model }) => (model.remoteRequested ? {} : undefined),
    },
  },
}).make({
  init: () => ({
    s3Form: null,
    s3Action: 'idle' as const,
    remoteRequested: false,
    rekeyCurrent: '',
    rekeyNew: '',
    rekeyWorking: false,
    pwCurrent: '',
    pwNew: '',
    pwWorking: false,
  }),
  update: {
    RefreshRequested: $ =>
      $.run(InvalidateQueries.make({ keys: ['backups'] }).pipe(Command.asNoop)),
    UpdatedS3Field: ($, { field, value }) => {
      const base =
        $.model.s3Form ??
        formFromConfig(
          AsyncResult.isSuccess($.queries.backups) ? $.queries.backups.value.config : null,
        )
      return $.evolve({ s3Form: { ...base, [field]: value } })
    },
    UpdatedS3Bool: ($, { field, value }) => {
      const base =
        $.model.s3Form ??
        formFromConfig(
          AsyncResult.isSuccess($.queries.backups) ? $.queries.backups.value.config : null,
        )
      return $.evolve({ s3Form: { ...base, [field]: value } })
    },
    SubmittedS3: $ => {
      const f =
        $.model.s3Form ??
        formFromConfig(
          AsyncResult.isSuccess($.queries.backups) ? $.queries.backups.value.config : null,
        )
      const secret = f.secretAccessKey.trim()
      const base = {
        enabled: f.enabled,
        endpoint: f.endpoint.trim(),
        region: f.region.trim() || 'auto',
        bucket: f.bucket.trim(),
        prefix: f.prefix.trim(),
        accessKeyId: f.accessKeyId.trim(),
        pathStyle: f.pathStyle,
        every: Math.max(3600, Number(f.everySeconds) || 86400),
        keep: Math.max(0, Number(f.keep) || 14),
      }
      return $.evolve({ s3Action: 'saving' }).run(
        SaveS3Backup.make(secret ? { ...base, secretAccessKey: secret } : base),
      )
    },
    ClickedRunNow: $ => $.evolve({ s3Action: 'running' }).run(RunBackupNow.make()),
    ConfirmedClearS3: $ => $.evolve({ s3Action: 'disabling' }).run(DisableS3Backup.make()),
    S3Done: ($, { ok, cleared }) => {
      if (!ok) return $.evolve({ s3Action: 'idle' })
      if (cleared === true) {
        return $.evolve({
          s3Action: 'idle',
          s3Form: null,
          remoteRequested: false,
        })
      }
      return $.evolve({
        s3Action: 'idle',
        s3Form: null,
      })
    },
    ClickedLoadRemote: $ =>
      $.model.remoteRequested
        ? $.run(InvalidateQueries.make({ keys: ['backups'] }).pipe(Command.asNoop))
        : $.evolve({ remoteRequested: true }),
    UpdatedRekeyCurrent: ($, { value }) => $.evolve({ rekeyCurrent: value }),
    UpdatedRekeyNew: ($, { value }) => $.evolve({ rekeyNew: value }),
    ClickedGenerateKey: $ => $.evolve({ rekeyNew: generateKey() }),
    SubmittedRekey: $ => {
      if (!$.model.rekeyCurrent || !$.model.rekeyNew) return $.model
      return $.evolve({ rekeyWorking: true }).run(
        RekeyDatabase.make({ currentKey: $.model.rekeyCurrent, newKey: $.model.rekeyNew }),
      )
    },
    RekeyDone: ($, { ok }) =>
      ok
        ? $.evolve({ rekeyWorking: false, rekeyCurrent: '', rekeyNew: '' })
        : $.evolve({ rekeyWorking: false }),
    UpdatedPwCurrent: ($, { value }) => $.evolve({ pwCurrent: value }),
    UpdatedPwNew: ($, { value }) => $.evolve({ pwNew: value }),
    SubmittedPassword: $ => {
      if (!$.model.pwCurrent || !$.model.pwNew) return $.model
      return $.evolve({ pwWorking: true }).run(
        UpdateDashboardPassword.make({
          currentPassword: $.model.pwCurrent,
          newPassword: $.model.pwNew,
        }),
      )
    },
    PasswordDone: ($, { ok }) =>
      ok
        ? $.evolve({ pwWorking: false, pwCurrent: '', pwNew: '' })
        : $.evolve({ pwWorking: false }),
  },
  view: (h, model) => {
    const backups = h.queries.backups
    const backupsData = queryValue(backups)
    if (backupsData === undefined) {
      if (AsyncResult.isFailure(backups)) {
        return Page(
          h,
          { title: 'Backups & Security' },
          PageError(
            h,
            queryErrorMessage(backups, 'Failed to load backups'),
            BackupsMessage.RefreshRequested(),
          ),
        )
      }
      return Page(h, { title: 'Backups & Security' }, SettingsSkeleton(h))
    }

    const cfg = backupsData.config
    const status = backupsData.status
    const form = model.s3Form ?? formFromConfig(cfg)
    const intervalOptions = resolveIntervalOptions(form.everySeconds)
    const remoteView = buildRemoteView(h.queries.remote, model.remoteRequested, model.s3Action)

    return Page(
      h,
      {
        title: 'Backups & Security',
        actions: h.a
          .attrs({ href: '/api/backup/download' })
          .class(buttonClass({ variant: 'outline', size: 'sm' }))
          .children(DownloadIcon(h, { className: 'size-3.5' }), 'Download snapshot'),
      },
      h.div.class('flex flex-col gap-8').children(
        Section(
          h,
          'S3 Scheduled Backups',
          renderS3ScheduledSection(h, { cfg, status, form, intervalOptions, model: remoteView }),
        ),
        Section(
          h,
          'Rotate Encryption Key',
          h.form
            .class(
              'flex flex-col gap-1 rounded-[10px] border border-border bg-card px-4 py-3 shadow-[var(--shadow-card)]',
            )
            .on('submit', BackupsMessage.SubmittedRekey())
            .children(
              FieldRow(
                h,
                { id: 'rekey-current', label: 'Current key' },
                h.input
                  .attrs({
                    id: 'rekey-current',
                    type: 'password',
                    placeholder: 'Current encryption key',
                  })
                  .value(model.rekeyCurrent)
                  .class(inputClass())
                  .on('input', ({ value }) => BackupsMessage.UpdatedRekeyCurrent({ value })),
              ),
              FieldRow(
                h,
                { id: 'rekey-new', label: 'New key' },
                h.div.class('flex gap-2').children(
                  h.input
                    .attrs({ id: 'rekey-new', placeholder: 'New encryption key' })
                    .value(model.rekeyNew)
                    .class(inputClass('font-mono'))
                    .on('input', ({ value }) => BackupsMessage.UpdatedRekeyNew({ value })),
                  h.button
                    .attrs({ type: 'button' })
                    .class(buttonClass({ variant: 'outline' }))
                    .on('click', BackupsMessage.ClickedGenerateKey())
                    .children(RefreshCwIcon(h, { className: 'size-3.5' }), 'Generate'),
                ),
              ),
              h.div.class('mt-3').children(
                h.button
                  .attrs({ type: 'submit' })
                  .disabled(model.rekeyWorking || !model.rekeyCurrent || !model.rekeyNew)
                  .class(buttonClass())
                  .children(
                    KeyRoundIcon(h, { className: 'size-3.5' }),
                    model.rekeyWorking ? 'Rekeying…' : 'Rekey Database',
                  ),
              ),
            ),
        ),
        Section(
          h,
          'Dashboard Password',
          h.form
            .class(
              'flex flex-col gap-1 rounded-[10px] border border-border bg-card px-4 py-3 shadow-[var(--shadow-card)]',
            )
            .on('submit', BackupsMessage.SubmittedPassword())
            .children(
              FieldRow(
                h,
                { id: 'pw-current', label: 'Current password' },
                h.input
                  .attrs({
                    id: 'pw-current',
                    type: 'password',
                    placeholder: 'Current password',
                  })
                  .value(model.pwCurrent)
                  .class(inputClass())
                  .on('input', ({ value }) => BackupsMessage.UpdatedPwCurrent({ value })),
              ),
              FieldRow(
                h,
                { id: 'pw-new', label: 'New password' },
                h.input
                  .attrs({ id: 'pw-new', type: 'password', placeholder: 'New password' })
                  .value(model.pwNew)
                  .class(inputClass())
                  .on('input', ({ value }) => BackupsMessage.UpdatedPwNew({ value })),
              ),
              h.div.class('mt-3').children(
                h.button
                  .attrs({ type: 'submit' })
                  .disabled(model.pwWorking || !model.pwCurrent || !model.pwNew)
                  .class(buttonClass({ variant: 'outline' }))
                  .children(model.pwWorking ? 'Updating…' : 'Update Password'),
              ),
            ),
        ),
      ),
    )
  },
})

function buildRemoteView(
  remote: AsyncResult.AsyncResult<
    { readonly objects: ReadonlyArray<BackupObject> },
    DisplayableError
  >,
  remoteRequested: boolean,
  s3Action: 'idle' | 'saving' | 'running' | 'disabling',
) {
  return {
    s3Action,
    remoteLoading: remoteRequested && AsyncResult.isWaiting(remote),
    remoteLoaded: remoteRequested && !AsyncResult.isInitial(remote),
    remoteError: AsyncResult.isFailure(remote)
      ? queryErrorMessage(remote, 'Failed to load snapshots')
      : null,
    remoteObjects: AsyncResult.isSuccess(remote) ? remote.value.objects : [],
  }
}

function renderS3ScheduledSection(
  h: Html.H<typeof BackupsMessage.Type>,
  opts: {
    readonly cfg: BackupsPayload['config']
    readonly status: BackupsPayload['status']
    readonly form: typeof S3FormSchema.Type
    readonly intervalOptions: ReadonlyArray<{ readonly value: string; readonly label: string }>
    readonly model: {
      readonly s3Action: 'idle' | 'saving' | 'running' | 'disabling'
      readonly remoteLoading: boolean
      readonly remoteLoaded: boolean
      readonly remoteError: string | null
      readonly remoteObjects: ReadonlyArray<BackupObject>
    }
  },
) {
  const { cfg, status, form, intervalOptions, model } = opts
  return h.div
    .class('rounded-[10px] border border-border bg-card px-4 py-3 shadow-[var(--shadow-card)]')
    .children(
      h.form
        .class('flex flex-col gap-1')
        .on('submit', BackupsMessage.SubmittedS3())
        .children(
          FieldRow(
            h,
            { labelId: 'bk-enabled-label', label: 'Enabled' },
            Switch(h, {
              key: 'bk-enabled',
              props: { checked: form.enabled, ariaLabelledby: 'bk-enabled-label' },
              onEmit: {
                CheckedChanged: ({ checked }) =>
                  BackupsMessage.UpdatedS3Bool({ field: 'enabled', value: checked }),
              },
            }),
          ),
          FieldRow(
            h,
            { id: 'bk-endpoint', label: 'Endpoint' },
            h.input
              .attrs({ id: 'bk-endpoint', placeholder: 'https://s3.amazonaws.com' })
              .value(form.endpoint)
              .class(inputClass('font-mono'))
              .on('input', ({ value }) =>
                BackupsMessage.UpdatedS3Field({ field: 'endpoint', value }),
              ),
          ),
          FieldRow(
            h,
            { id: 'bk-region', label: 'Region' },
            h.input
              .attrs({ id: 'bk-region', placeholder: 'auto' })
              .value(form.region)
              .class(inputClass('font-mono'))
              .on('input', ({ value }) =>
                BackupsMessage.UpdatedS3Field({ field: 'region', value }),
              ),
          ),
          FieldRow(
            h,
            { id: 'bk-bucket', label: 'Bucket' },
            h.input
              .attrs({ id: 'bk-bucket', placeholder: 'my-backups' })
              .value(form.bucket)
              .class(inputClass('font-mono'))
              .on('input', ({ value }) =>
                BackupsMessage.UpdatedS3Field({ field: 'bucket', value }),
              ),
          ),
          FieldRow(
            h,
            { id: 'bk-prefix', label: 'Prefix' },
            h.input
              .attrs({ id: 'bk-prefix', placeholder: 'blob-1' })
              .value(form.prefix)
              .class(inputClass('font-mono'))
              .on('input', ({ value }) =>
                BackupsMessage.UpdatedS3Field({ field: 'prefix', value }),
              ),
          ),
          FieldRow(
            h,
            { id: 'bk-access-key', label: 'Access key ID' },
            h.input
              .attrs({ id: 'bk-access-key', placeholder: 'AKIA...' })
              .value(form.accessKeyId)
              .class(inputClass('font-mono'))
              .on('input', ({ value }) =>
                BackupsMessage.UpdatedS3Field({ field: 'accessKeyId', value }),
              ),
          ),
          FieldRow(
            h,
            { id: 'bk-secret-key', label: 'Secret access key' },
            h.input
              .attrs({
                id: 'bk-secret-key',
                type: 'password',
                placeholder: cfg?.hasSecretAccessKey
                  ? 'Leave blank to keep existing key'
                  : 'Secret key',
              })
              .value(form.secretAccessKey)
              .class(inputClass())
              .on('input', ({ value }) =>
                BackupsMessage.UpdatedS3Field({ field: 'secretAccessKey', value }),
              ),
          ),
          FieldRow(
            h,
            { labelId: 'bk-interval-label', label: 'Schedule' },
            Select(h, {
              key: 'bk-interval',
              props: {
                items: intervalOptions,
                value: form.everySeconds,
                ariaLabelledby: 'bk-interval-label',
                triggerClassName: 'w-full sm:w-48',
              },
              onEmit: {
                Changed: ({ value }) =>
                  value
                    ? BackupsMessage.UpdatedS3Field({ field: 'everySeconds', value })
                    : undefined,
              },
            }),
          ),
          FieldRow(
            h,
            { id: 'bk-keep', label: 'Keep snapshots' },
            h.input
              .attrs({ id: 'bk-keep', type: 'number', min: '0', placeholder: '14' })
              .value(form.keep)
              .class(inputClass('w-full font-mono sm:w-28'))
              .on('input', ({ value }) => BackupsMessage.UpdatedS3Field({ field: 'keep', value })),
          ),
          FieldRow(
            h,
            { labelId: 'bk-path-style-label', label: 'Path-style URLs' },
            Switch(h, {
              key: 'bk-path-style',
              props: { checked: form.pathStyle, ariaLabelledby: 'bk-path-style-label' },
              onEmit: {
                CheckedChanged: ({ checked }) =>
                  BackupsMessage.UpdatedS3Bool({ field: 'pathStyle', value: checked }),
              },
            }),
          ),
          renderS3StatusSummary(h, status),
          renderS3FormActions(h, cfg !== null, model.s3Action),
        ),
      cfg
        ? h.div
            .class('mt-4 border-t border-border pt-2')
            .children(CopyFilesRow(h, { key: 'copy-files' }))
        : null,
      cfg ? renderRemoteSnapshots(h, model) : null,
    )
}

function resolveIntervalOptions(everySeconds: string) {
  if (INTERVAL_OPTIONS.some(o => o.value === everySeconds)) return INTERVAL_OPTIONS
  return [
    ...INTERVAL_OPTIONS,
    {
      value: everySeconds,
      label: `Every ${Math.max(1, Math.round(Number(everySeconds) / 3600))}h`,
    },
  ]
}

function renderS3StatusSummary(
  h: Html.H<typeof BackupsMessage.Type>,
  status: BackupsPayload['status'],
) {
  return h.div
    .class('contents')
    .children(
      status.lastError
        ? h.p.class('pt-2 text-xs text-destructive').children(`Last error: ${status.lastError}`)
        : null,
      status.lastBackupKey
        ? h.p
            .class('pt-2 text-xs text-muted-foreground')
            .children(
              'Last backup: ',
              h.span.class('font-mono').children(status.lastBackupKey),
              status.lastBackupSize !== null ? ` · ${formatBytes(status.lastBackupSize)}` : '',
              status.lastBackupAt !== null
                ? ` · ${formatDateTime(new Date(status.lastBackupAt * 1000))}`
                : '',
            )
        : null,
    )
}

function renderS3FormActions(
  h: Html.H<typeof BackupsMessage.Type>,
  hasConfig: boolean,
  s3Action: 'idle' | 'saving' | 'running' | 'disabling',
) {
  return h.div.class('mt-3 flex flex-wrap gap-2').children(
    h.button
      .attrs({ type: 'submit' })
      .disabled(s3Action === 'saving' || s3Action === 'disabling')
      .class(buttonClass())
      .children(s3Action === 'saving' ? 'Saving…' : 'Save'),
    hasConfig
      ? h.div.class('contents').children(
          h.button
            .attrs({ type: 'button' })
            .disabled(s3Action === 'running' || s3Action === 'disabling')
            .class(buttonClass({ variant: 'outline' }))
            .on('click', BackupsMessage.ClickedRunNow())
            .children(
              PlayIcon(h, { className: 'size-3.5' }),
              s3Action === 'running' ? 'Running…' : 'Run backup now',
            ),
          ConfirmDialog(h, {
            key: 'clear-s3',
            props: {
              title: 'Clear S3 backup config?',
              detail:
                'Removes stored S3 credentials and stops scheduled uploads. Existing files in S3 are not deleted.',
              confirmLabel: 'Clear',
              triggerLabel: 'Clear config',
              triggerVariant: 'ghost',
              icon: 'trash-2',
              disabled: s3Action === 'disabling',
              triggerClassName:
                'text-muted-foreground hover:bg-destructive/10 hover:text-destructive',
            },
            onEmit: { Confirmed: () => BackupsMessage.ConfirmedClearS3() },
          }),
        )
      : null,
  )
}

function renderRemoteSnapshots(
  h: Html.H<typeof BackupsMessage.Type>,
  model: {
    readonly remoteLoading: boolean
    readonly remoteLoaded: boolean
    readonly remoteError: string | null
    readonly remoteObjects: ReadonlyArray<BackupObject>
  },
) {
  const buttonText = model.remoteLoading
    ? 'Loading…'
    : model.remoteLoaded
      ? 'Refresh list'
      : 'List snapshots'
  return h.div.class('mt-2 space-y-2 border-t border-border pt-4').children(
    h.div.class('flex items-center justify-between gap-2').children(
      h.span.class('text-xs font-medium text-muted-foreground').children('Remote snapshots'),
      h.button
        .attrs({ type: 'button' })
        .disabled(model.remoteLoading)
        .class(buttonClass({ variant: 'outline', size: 'xs' }))
        .on('click', BackupsMessage.ClickedLoadRemote())
        .children(ListIcon(h, { className: 'size-3.5' }), buttonText),
    ),
    model.remoteError ? h.p.class('text-xs text-destructive').children(model.remoteError) : null,
    model.remoteLoaded && !model.remoteError
      ? model.remoteObjects.length === 0
        ? EmptyLine(h, 'No snapshots in bucket yet.')
        : h.ul
            .class(
              'max-h-[133px] divide-y divide-border overflow-y-auto overscroll-contain rounded-xl border border-border bg-background',
            )
            .children(
              model.remoteObjects.map(obj =>
                h.li
                  .key(obj.key)
                  .class('flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs')
                  .children(
                    h.span.class('truncate font-mono text-foreground').children(obj.key),
                    h.span
                      .class('shrink-0 text-muted-foreground tabular-nums')
                      .children(
                        `${formatBytes(obj.size)}${obj.lastModified ? ` · ${formatDateTime(new Date(obj.lastModified))}` : ''}`,
                      ),
                  ),
              ),
            )
      : null,
  )
}
