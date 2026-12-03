import type { BackupConfig, BackupEntry, BackupState } from '@blob-1/contracts'
import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { AtomMachine } from '@typeonce/effect-machine/reactivity'
import { MachineState, useMachineResult } from '@typeonce/effect-machine-react'
import { AsyncResult } from 'effect/reactivity'
import { RefreshCw } from 'lucide-react'
import { type FormEvent, useEffect, useState } from 'react'

import { ConfirmDialog } from '~/components/ConfirmDialog'
import { EmptyLine, FieldError, FieldRow, Page, PageError, Section } from '~/components/layout/Page'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'
import { Switch } from '~/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { MachineAtoms } from '~/lib/runtime'
import { createPersistentMachineContext } from '~/lib/shellMachines'
import { matchCached } from '~/lib/useBackgroundRefresh'

import { BackupsEvents, type BackupsInput, BackupsMachine } from './backupsMachine'
import { backupsPageAtom } from './backupsState'

const BackupsOwner = createPersistentMachineContext(
  'backups',
  ({ input }: { readonly input: BackupsInput }) => MachineAtoms.make(BackupsMachine, input),
)

const INTERVAL_OPTIONS = [
  { value: '21600', label: 'Every 6 hours' },
  { value: '43200', label: 'Every 12 hours' },
  { value: '86400', label: 'Daily' },
  { value: '604800', label: 'Weekly' },
]

const formatBackupInterval = (seconds: number): string => {
  if (seconds % 86400 === 0) {
    const days = seconds / 86400
    return `Every ${days} day${days === 1 ? '' : 's'}`
  }
  if (seconds % 3600 === 0) {
    const hours = seconds / 3600
    return `Every ${hours} hour${hours === 1 ? '' : 's'}`
  }
  const minutes = Math.round(seconds / 60)
  return `Every ${minutes} minutes`
}

const formatDateTime = (date: Date): string =>
  Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

const formatBackupTimestamp = (seconds: number | null): string =>
  seconds === null ? '—' : formatDateTime(new Date(seconds * 1000))

const formatBackupIso = (iso: string | null): string =>
  iso === null ? '—' : formatDateTime(new Date(iso))

const formatBytes = (size: number): string => {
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

/** The S3 backups settings page. */
export function BackupsPage() {
  const result = useAtomValue(backupsPageAtom)
  const retry = useAtomRefresh(backupsPageAtom)
  return matchCached(result, {
    onInitial: () => (
      <Page title="Backups">
        <EmptyLine>Loading…</EmptyLine>
      </Page>
    ),
    onFailure: failure => (
      <Page title="Backups">
        <PageError cause={failure.cause} onRetry={retry} />
      </Page>
    ),
    onSuccess: value => (
      <BackupsOwner.Provider input={value}>
        <BackupsContent />
      </BackupsOwner.Provider>
    ),
  })
}

function BackupsContent() {
  const machine = BackupsOwner.useMachine()
  const send = useAtomSet(machine.send)
  useEffect(() => {
    send(BackupsEvents.Refresh())
  }, [send])
  const isRefreshing = AsyncResult.getOrElse(
    useMachineResult(AtomMachine.matches(machine, 'Sync.Refreshing')),
    () => false,
  )

  return (
    <Page
      title="Backups"
      actions={
        <>
          <span aria-live="polite" className="text-xs text-muted-foreground empty:sr-only">
            {isRefreshing ? 'Refreshing…' : null}
          </span>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Refresh backup status"
                  disabled={isRefreshing}
                  onClick={() => send(BackupsEvents.Refresh())}
                >
                  <RefreshCw />
                </Button>
              }
            />
            <TooltipContent>
              {isRefreshing ? 'Refreshing…' : 'Refresh backup status'}
            </TooltipContent>
          </Tooltip>
        </>
      }
    >
      <MachineState machine={machine} path="">
        {({ value, states }) => (
          <BackupsBody
            data={value.data}
            backups={value.backups}
            listLoaded={value.listLoaded}
            listError={value.listError}
            busy={states.Action.state.path !== 'Action.Idle'}
            testing={states.Action.state.path === 'Action.Testing'}
            runningAction={states.Action.state.path === 'Action.Running'}
            listLoading={states.List.state.path === 'List.Loading'}
          />
        )}
      </MachineState>
    </Page>
  )
}

interface BackupsBodyProps {
  readonly data: BackupState
  readonly backups: ReadonlyArray<BackupEntry>
  readonly listLoaded: boolean
  readonly listError: string | null
  readonly busy: boolean
  readonly testing: boolean
  readonly runningAction: boolean
  readonly listLoading: boolean
}

function BackupsBody(props: BackupsBodyProps) {
  const machine = BackupsOwner.useMachine()
  const send = useAtomSet(machine.send)
  const config = props.data.config
  const destinationKey =
    config === null
      ? ''
      : JSON.stringify([
          config.endpoint,
          config.region,
          config.bucket,
          config.prefix.replace(/^\/+|\/+$/g, ''),
          config.pathStyle,
        ])
  useEffect(() => {
    if (destinationKey !== '') send(BackupsEvents.RefreshList())
  }, [send, destinationKey])

  return (
    <>
      <Section title="Configuration">
        <ConfigForm
          key={props.data.config === null ? 'new' : 'edit'}
          config={props.data.config}
          busy={props.busy}
        />
      </Section>
      {props.data.config === null ? null : (
        <>
          <StatusSection
            state={props.data}
            busy={props.busy}
            testing={props.testing}
            runningAction={props.runningAction}
          />
          <RecentBackups
            backups={props.backups}
            loaded={props.listLoaded}
            error={props.listError}
            loading={props.listLoading}
          />
        </>
      )}
    </>
  )
}

interface BackupDraft {
  readonly enabled: boolean
  readonly endpoint: string
  readonly region: string
  readonly bucket: string
  readonly prefix: string
  readonly accessKeyId: string
  readonly secretAccessKey: string
  readonly pathStyle: boolean
  readonly every: string
  readonly keep: string
}

type FieldErrors = Partial<Record<keyof BackupDraft, string>>

const emptyBackupDraft: BackupDraft = {
  enabled: true,
  endpoint: '',
  region: 'auto',
  bucket: '',
  prefix: '',
  accessKeyId: '',
  secretAccessKey: '',
  pathStyle: false,
  every: '86400',
  keep: '14',
}

const draftFromConfig = (config: BackupConfig | null): BackupDraft =>
  config === null
    ? emptyBackupDraft
    : {
        enabled: config.enabled,
        endpoint: config.endpoint,
        region: config.region,
        bucket: config.bucket,
        prefix: config.prefix,
        accessKeyId: config.accessKeyId,
        secretAccessKey: '',
        pathStyle: config.pathStyle,
        every: String(config.every),
        keep: String(config.keep),
      }

const fieldIds = {
  endpoint: 'backup-endpoint',
  region: 'backup-region',
  bucket: 'backup-bucket',
  accessKeyId: 'backup-access-key-id',
  secretAccessKey: 'backup-secret-access-key',
  keep: 'backup-keep',
} as const
type ValidatedField = keyof typeof fieldIds

const validateDraft = (draft: BackupDraft, secretRequired: boolean) => {
  const errors: FieldErrors = {}
  if (draft.endpoint.trim() === '') errors.endpoint = 'Required'
  if (draft.region.trim() === '') errors.region = 'Required'
  if (draft.bucket.trim() === '') errors.bucket = 'Required'
  if (draft.accessKeyId.trim() === '') errors.accessKeyId = 'Required'
  if (secretRequired && draft.secretAccessKey.trim() === '') {
    errors.secretAccessKey = 'Required'
  }
  if (!/^\d+$/.test(draft.keep.trim())) {
    errors.keep = 'Enter a whole number (0 keeps all backups)'
  }
  const order: ReadonlyArray<ValidatedField> = [
    'endpoint',
    'region',
    'bucket',
    'accessKeyId',
    'secretAccessKey',
    'keep',
  ]
  const firstField = order.find(field => errors[field] !== undefined) ?? null
  return { errors, firstField }
}

interface ConfigFormProps {
  readonly config: BackupConfig | null
  readonly busy: boolean
}

function ConfigForm(props: ConfigFormProps) {
  const machine = BackupsOwner.useMachine()
  const send = useAtomSet(machine.send)
  const [draft, setDraft] = useState<BackupDraft>(() => draftFromConfig(props.config))
  const [errors, setErrors] = useState<FieldErrors>({})
  const hasStoredSecret = props.config?.hasSecretKey ?? false
  const intervalOptions = INTERVAL_OPTIONS.some(option => option.value === draft.every)
    ? INTERVAL_OPTIONS
    : [
        ...INTERVAL_OPTIONS,
        { value: draft.every, label: formatBackupInterval(Number(draft.every)) },
      ]

  const editField = <K extends keyof BackupDraft>(field: K, value: BackupDraft[K]) => {
    setDraft(current => ({ ...current, [field]: value }))
    setErrors(current => {
      if (current[field] === undefined) return current
      const next = { ...current }
      delete next[field]
      return next
    })
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const validation = validateDraft(draft, !hasStoredSecret)
    setErrors(validation.errors)
    if (validation.firstField !== null) {
      document.getElementById(fieldIds[validation.firstField])?.focus()
      return
    }
    const secret = draft.secretAccessKey.trim()
    send(
      BackupsEvents.Save({
        draft: {
          enabled: draft.enabled,
          endpoint: draft.endpoint.trim(),
          region: draft.region.trim(),
          bucket: draft.bucket.trim(),
          prefix: draft.prefix.trim(),
          accessKeyId: draft.accessKeyId.trim(),
          secretAccessKey: secret === '' ? null : secret,
          pathStyle: draft.pathStyle,
          every: Number(draft.every),
          keep: Number(draft.keep.trim()),
        },
      }),
    )
  }

  return (
    <form noValidate onSubmit={submit}>
      <ConfigSwitch
        id="backup-enabled"
        label="Enabled"
        checked={draft.enabled}
        disabled={props.busy}
        onChange={enabled => editField('enabled', enabled)}
      />
      <ConfigField
        id="backup-endpoint"
        label="Endpoint"
        value={draft.endpoint}
        error={errors.endpoint}
        placeholder="https://<account>.r2.cloudflarestorage.com"
        disabled={props.busy}
        onChange={value => editField('endpoint', value)}
      />
      <ConfigField
        id="backup-region"
        label="Region"
        value={draft.region}
        error={errors.region}
        placeholder="auto"
        disabled={props.busy}
        onChange={value => editField('region', value)}
      />
      <ConfigField
        id="backup-bucket"
        label="Bucket"
        value={draft.bucket}
        error={errors.bucket}
        disabled={props.busy}
        onChange={value => editField('bucket', value)}
      />
      <ConfigField
        id="backup-prefix"
        label="Prefix"
        value={draft.prefix}
        placeholder="blob-1/backups"
        disabled={props.busy}
        onChange={value => editField('prefix', value)}
      />
      <ConfigField
        id="backup-access-key-id"
        label="Access key ID"
        value={draft.accessKeyId}
        error={errors.accessKeyId}
        disabled={props.busy}
        onChange={value => editField('accessKeyId', value)}
      />
      <ConfigField
        id="backup-secret-access-key"
        label="Secret access key"
        value={draft.secretAccessKey}
        error={errors.secretAccessKey}
        placeholder={hasStoredSecret ? 'Leave blank to keep stored key' : 'Secret access key'}
        password
        disabled={props.busy}
        onChange={value => editField('secretAccessKey', value)}
      />
      <ConfigSwitch
        id="backup-path-style"
        label="Path-style URLs"
        checked={draft.pathStyle}
        disabled={props.busy}
        onChange={pathStyle => editField('pathStyle', pathStyle)}
      />
      <FieldRow id="backup-interval" label="Interval">
        <Select
          value={draft.every}
          items={intervalOptions}
          disabled={props.busy}
          onValueChange={value => {
            if (value !== null) editField('every', value)
          }}
        >
          <SelectTrigger id="backup-interval" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {intervalOptions.map(option => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </FieldRow>
      <ConfigField
        id="backup-keep"
        label="Retention"
        value={draft.keep}
        error={errors.keep}
        placeholder="0 = keep all"
        numeric
        disabled={props.busy}
        onChange={value => editField('keep', value)}
      />
      <div className="flex items-center justify-end gap-2 pt-3">
        {props.config === null ? null : (
          <ConfirmDialog
            tooltip="Remove backup configuration"
            trigger={
              <Button type="button" variant="outline" disabled={props.busy}>
                Remove config
              </Button>
            }
            title="Remove backup configuration?"
            detail="The stored S3 settings and backup status are removed."
            confirmLabel="Remove"
            onConfirm={() => send(BackupsEvents.Clear())}
          />
        )}
        <Button type="submit" disabled={props.busy}>
          Save
        </Button>
      </div>
    </form>
  )
}

interface ConfigFieldProps {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly error?: string | undefined
  readonly placeholder?: string
  readonly password?: boolean
  readonly numeric?: boolean
  readonly disabled: boolean
  readonly onChange: (value: string) => void
}

function ConfigField(props: ConfigFieldProps) {
  return (
    <FieldRow id={props.id} label={props.label}>
      <Input
        id={props.id}
        type={props.password === true ? 'password' : 'text'}
        autoComplete={props.password === true ? 'off' : undefined}
        inputMode={props.numeric === true ? 'numeric' : undefined}
        className="font-mono"
        placeholder={props.placeholder}
        value={props.value}
        disabled={props.disabled}
        aria-invalid={props.error !== undefined}
        aria-describedby={props.error === undefined ? undefined : `${props.id}-error`}
        onChange={event => props.onChange(event.target.value)}
      />
      {props.error === undefined ? null : (
        <FieldError id={`${props.id}-error`}>{props.error}</FieldError>
      )}
    </FieldRow>
  )
}

interface ConfigSwitchProps {
  readonly id: string
  readonly label: string
  readonly checked: boolean
  readonly disabled: boolean
  readonly onChange: (checked: boolean) => void
}

function ConfigSwitch(props: ConfigSwitchProps) {
  return (
    <FieldRow labelId={props.id} label={props.label}>
      <div className="flex h-10 items-center md:h-8">
        <Switch
          aria-labelledby={props.id}
          checked={props.checked}
          disabled={props.disabled}
          onCheckedChange={props.onChange}
        />
      </div>
    </FieldRow>
  )
}

interface StatusSectionProps {
  readonly state: BackupState
  readonly busy: boolean
  readonly testing: boolean
  readonly runningAction: boolean
}

function StatusSection(props: StatusSectionProps) {
  const machine = BackupsOwner.useMachine()
  const send = useAtomSet(machine.send)
  const running = props.runningAction || props.state.running

  return (
    <Section
      title="Status"
      action={
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={props.busy}
            onClick={() => send(BackupsEvents.Test())}
          >
            {props.testing ? 'Testing…' : 'Test connection'}
          </Button>
          <Button
            size="sm"
            disabled={props.busy || props.state.running}
            onClick={() => send(BackupsEvents.Run())}
          >
            {running ? 'Running…' : 'Back up now'}
          </Button>
        </div>
      }
    >
      <StatusBody state={props.state} />
    </Section>
  )
}

interface StatusBodyProps {
  readonly state: BackupState
}

function StatusBody(props: StatusBodyProps) {
  const { state } = props
  const hasLastBackup =
    state.lastBackupAt !== null || state.lastBackupKey !== null || state.lastBackupSize !== null

  return (
    <>
      {state.lastError === null ? null : (
        <p className="py-1 text-sm break-words text-destructive [overflow-wrap:anywhere]">
          {state.lastError}
        </p>
      )}
      {hasLastBackup ? (
        <LastBackupDetails state={state} />
      ) : state.lastError === null ? (
        <EmptyLine>No backups yet.</EmptyLine>
      ) : null}
      {state.running ? (
        <p className="pt-1 text-xs text-muted-foreground">Backup in progress…</p>
      ) : null}
    </>
  )
}

interface LastBackupDetailsProps {
  readonly state: BackupState
}

function LastBackupDetails(props: LastBackupDetailsProps) {
  const { state } = props
  return (
    <dl className="flex flex-col gap-2 py-1 text-sm">
      {state.lastBackupAt === null ? null : (
        <div className="flex items-baseline justify-between gap-4">
          <dt className="shrink-0 text-muted-foreground">Last backup</dt>
          <dd className="text-right tabular-nums">{formatBackupTimestamp(state.lastBackupAt)}</dd>
        </div>
      )}
      {state.lastBackupKey === null ? null : (
        <div className="flex items-baseline justify-between gap-4">
          <dt className="shrink-0 text-muted-foreground">Key</dt>
          <dd className="min-w-0 truncate font-mono text-xs">{state.lastBackupKey}</dd>
        </div>
      )}
      {state.lastBackupSize === null ? null : (
        <div className="flex items-baseline justify-between gap-4">
          <dt className="shrink-0 text-muted-foreground">Size</dt>
          <dd className="tabular-nums">{formatBytes(state.lastBackupSize)}</dd>
        </div>
      )}
    </dl>
  )
}

interface RecentBackupsProps {
  readonly backups: ReadonlyArray<BackupEntry>
  readonly loaded: boolean
  readonly error: string | null
  readonly loading: boolean
}

function RecentBackups(props: RecentBackupsProps) {
  const machine = BackupsOwner.useMachine()
  const send = useAtomSet(machine.send)
  return (
    <Section
      title="Recent backups"
      action={
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="outline"
                size="icon"
                aria-label="Refresh backups"
                disabled={props.loading}
                onClick={() => send(BackupsEvents.RefreshList())}
              >
                <RefreshCw />
              </Button>
            }
          />
          <TooltipContent>{props.loading ? 'Refreshing…' : 'Refresh backups'}</TooltipContent>
        </Tooltip>
      }
    >
      {props.error !== null ? (
        <p className="text-xs text-destructive">{props.error}</p>
      ) : !props.loaded ? (
        <EmptyLine>Loading…</EmptyLine>
      ) : props.backups.length === 0 ? (
        <EmptyLine>No backups yet.</EmptyLine>
      ) : (
        <ul className="flex flex-col divide-y">
          {props.backups.map(entry => (
            <BackupRow key={entry.key} entry={entry} />
          ))}
        </ul>
      )}
    </Section>
  )
}

interface BackupRowProps {
  readonly entry: BackupEntry
}

function BackupRow(props: BackupRowProps) {
  return (
    <li className="flex items-center gap-3 px-1 py-2.5">
      <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
        {props.entry.key}
      </span>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {formatBytes(props.entry.size)}
      </span>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {formatBackupIso(props.entry.lastModified)}
      </span>
    </li>
  )
}
