import type { BackupObject, BackupsPayload } from '@blob-1/contracts'
import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { MachineState } from '@typeonce/effect-machine-react'
import { Download, KeyRound, List, Play, RefreshCw, Trash2 } from 'lucide-react'
import { type FormEvent, useCallback, useEffect, useState } from 'react'

import { ConfirmDialog } from '~/components/ConfirmDialog'
import { EmptyLine, FieldRow, Page, PageError, Section } from '~/components/layout/Page'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'
import { Switch } from '~/components/ui/switch'
import { MachineAtoms } from '~/lib/runtime'
import { createPersistentMachineContext } from '~/lib/shellMachines'
import { matchCached, useChangeRefresh } from '~/lib/useBackgroundRefresh'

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

export function BackupsPage() {
  const result = useAtomValue(backupsPageAtom)
  const retry = useAtomRefresh(backupsPageAtom)
  return matchCached(result, {
    onInitial: () => (
      <Page title="Backups & Security">
        <EmptyLine>Loading…</EmptyLine>
      </Page>
    ),
    onFailure: failure => (
      <Page title="Backups & Security">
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
  const refresh = useCallback(() => send(BackupsEvents.Refresh()), [send])

  useEffect(() => {
    refresh()
  }, [refresh])
  useChangeRefresh('backups', refresh)

  return (
    <Page title="Backups & Security">
      <MachineState machine={machine} path="">
        {({ value, states }) => (
          <div className="flex flex-col gap-8">
            <Section title="Local Snapshot">
              <div className="rounded-[10px] border border-border bg-card px-4 py-3 shadow-[var(--shadow-card)]">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    window.location.href = '/api/backup/download'
                  }}
                >
                  <Download data-icon="inline-start" />
                  Download encrypted backup
                </Button>
              </div>
            </Section>

            <Section title="S3 Scheduled Backups">
              <div className="rounded-[10px] border border-border bg-card px-4 py-3 shadow-[var(--shadow-card)]">
                <S3BackupForm
                  key={`${value.s3SaveSeq}:${JSON.stringify(value.data.config)}`}
                  data={value.data}
                  saving={states.S3.state.path === 'S3.Saving'}
                  running={states.S3.state.path === 'S3.Running'}
                  disabling={states.S3.state.path === 'S3.Disabling'}
                  onSave={payload => send(BackupsEvents.SaveS3({ payload }))}
                  onRunNow={() => send(BackupsEvents.RunNow())}
                  onDisable={() => send(BackupsEvents.DisableS3())}
                />
                {value.data.config ? (
                  <RemoteBackupsList
                    objects={value.remoteBackups}
                    loaded={value.remoteLoaded}
                    loading={states.RemoteList.state.path === 'RemoteList.Loading'}
                    error={value.remoteError}
                    onLoad={() => send(BackupsEvents.LoadRemote())}
                  />
                ) : null}
              </div>
            </Section>

            <RekeySection
              key={value.rekeySeq}
              working={states.Rekey.state.path === 'Rekey.Working'}
              onRekey={(currentKey, newKey) => send(BackupsEvents.Rekey({ currentKey, newKey }))}
            />

            <PasswordSection
              key={value.passwordSeq}
              working={states.Password.state.path === 'Password.Working'}
              onSubmit={(currentPassword, newPassword) =>
                send(BackupsEvents.SetPassword({ currentPassword, newPassword }))
              }
            />
          </div>
        )}
      </MachineState>
    </Page>
  )
}

interface S3BackupFormProps {
  readonly data: BackupsPayload
  readonly saving: boolean
  readonly running: boolean
  readonly disabling: boolean
  readonly onSave: (payload: {
    readonly enabled: boolean
    readonly endpoint: string
    readonly region: string
    readonly bucket: string
    readonly prefix: string
    readonly accessKeyId: string
    readonly secretAccessKey?: string
    readonly pathStyle: boolean
    readonly every: number
    readonly keep: number
  }) => void
  readonly onRunNow: () => void
  readonly onDisable: () => void
}

const DEFAULT_S3_STATE = {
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

function initialS3State(cfg: BackupsPayload['config']) {
  if (!cfg) return DEFAULT_S3_STATE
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

function S3BackupForm(props: S3BackupFormProps) {
  const cfg = props.data.config
  const [form, setForm] = useState(() => initialS3State(cfg))

  const update = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => {
    setForm(prev => ({ ...prev, [key]: value }))
  }

  const intervalOptions = INTERVAL_OPTIONS.some(o => o.value === form.everySeconds)
    ? INTERVAL_OPTIONS
    : [
        ...INTERVAL_OPTIONS,
        {
          value: form.everySeconds,
          label: `Every ${Math.max(1, Math.round(Number(form.everySeconds) / 3600))}h`,
        },
      ]

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    const secret = form.secretAccessKey.trim()
    const payload = {
      enabled: form.enabled,
      endpoint: form.endpoint.trim(),
      region: form.region.trim() || 'auto',
      bucket: form.bucket.trim(),
      prefix: form.prefix.trim(),
      accessKeyId: form.accessKeyId.trim(),
      pathStyle: form.pathStyle,
      every: Math.max(3600, Number(form.everySeconds) || 86400),
      keep: Math.max(0, Number(form.keep) || 14),
    }
    props.onSave(secret ? { ...payload, secretAccessKey: secret } : payload)
  }

  return (
    <form className="flex flex-col gap-1" onSubmit={handleSubmit}>
      <FieldRow labelId="bk-enabled-label" label="Enabled">
        <Switch
          aria-labelledby="bk-enabled-label"
          checked={form.enabled}
          onCheckedChange={v => update('enabled', v)}
        />
      </FieldRow>

      <FieldRow id="bk-endpoint" label="Endpoint">
        <Input
          id="bk-endpoint"
          className="font-mono"
          placeholder="https://s3.amazonaws.com"
          value={form.endpoint}
          onChange={e => update('endpoint', e.target.value)}
        />
      </FieldRow>

      <FieldRow id="bk-region" label="Region">
        <Input
          id="bk-region"
          className="font-mono"
          placeholder="auto"
          value={form.region}
          onChange={e => update('region', e.target.value)}
        />
      </FieldRow>

      <FieldRow id="bk-bucket" label="Bucket">
        <Input
          id="bk-bucket"
          className="font-mono"
          placeholder="my-backups"
          value={form.bucket}
          onChange={e => update('bucket', e.target.value)}
        />
      </FieldRow>

      <FieldRow id="bk-prefix" label="Prefix">
        <Input
          id="bk-prefix"
          className="font-mono"
          placeholder="blob-1"
          value={form.prefix}
          onChange={e => update('prefix', e.target.value)}
        />
      </FieldRow>

      <FieldRow id="bk-access-key" label="Access key ID">
        <Input
          id="bk-access-key"
          className="font-mono"
          placeholder="AKIA..."
          value={form.accessKeyId}
          onChange={e => update('accessKeyId', e.target.value)}
        />
      </FieldRow>

      <FieldRow id="bk-secret-key" label="Secret access key">
        <Input
          id="bk-secret-key"
          type="password"
          placeholder={cfg?.hasSecretAccessKey ? 'Leave blank to keep existing key' : 'Secret key'}
          value={form.secretAccessKey}
          onChange={e => update('secretAccessKey', e.target.value)}
        />
      </FieldRow>

      <FieldRow labelId="bk-interval-label" label="Schedule">
        <Select
          value={form.everySeconds}
          onValueChange={v => {
            if (v) update('everySeconds', v)
          }}
        >
          <SelectTrigger aria-labelledby="bk-interval-label" className="w-full sm:w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {intervalOptions.map(option => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FieldRow>

      <FieldRow id="bk-keep" label="Keep snapshots">
        <Input
          id="bk-keep"
          type="number"
          min={0}
          className="w-full font-mono sm:w-28"
          placeholder="14"
          value={form.keep}
          onChange={e => update('keep', e.target.value)}
        />
      </FieldRow>

      <FieldRow labelId="bk-path-style-label" label="Path-style URLs">
        <Switch
          aria-labelledby="bk-path-style-label"
          checked={form.pathStyle}
          onCheckedChange={v => update('pathStyle', v)}
        />
      </FieldRow>

      <BackupStatusSummary status={props.data.status} />

      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="submit" disabled={props.saving || props.disabling}>
          {props.saving ? 'Saving…' : 'Save'}
        </Button>
        {cfg ? (
          <>
            <Button
              type="button"
              variant="outline"
              disabled={props.running || props.disabling}
              onClick={props.onRunNow}
            >
              <Play data-icon="inline-start" />
              {props.running ? 'Running…' : 'Run backup now'}
            </Button>
            <ConfirmDialog
              trigger={
                <Button
                  type="button"
                  variant="ghost"
                  disabled={props.disabling}
                  className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 data-icon="inline-start" />
                  Clear config
                </Button>
              }
              title="Clear S3 backup config?"
              detail="Removes stored S3 credentials and stops scheduled uploads. Existing files in S3 are not deleted."
              confirmLabel="Clear"
              onConfirm={props.onDisable}
            />
          </>
        ) : null}
      </div>
    </form>
  )
}

interface BackupStatusSummaryProps {
  readonly status: BackupsPayload['status']
}

function BackupStatusSummary(props: BackupStatusSummaryProps) {
  const { status } = props
  return (
    <>
      {status.lastError ? (
        <p className="pt-2 text-xs text-destructive">Last error: {status.lastError}</p>
      ) : null}
      {status.lastBackupKey ? (
        <p className="pt-2 text-xs text-muted-foreground">
          Last backup: <span className="font-mono">{status.lastBackupKey}</span>
          {status.lastBackupSize !== null ? ` · ${formatBytes(status.lastBackupSize)}` : ''}
          {status.lastBackupAt !== null
            ? ` · ${formatDateTime(new Date(status.lastBackupAt * 1000))}`
            : ''}
        </p>
      ) : null}
    </>
  )
}

interface RemoteBackupsListProps {
  readonly objects: ReadonlyArray<BackupObject>
  readonly loaded: boolean
  readonly loading: boolean
  readonly error: string | null
  readonly onLoad: () => void
}

function RemoteBackupsList(props: RemoteBackupsListProps) {
  return (
    <div className="mt-4 space-y-2 border-t border-border pt-4">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">Remote snapshots</span>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={props.loading}
          onClick={props.onLoad}
        >
          <List data-icon="inline-start" className="size-3.5" />
          {props.loading ? 'Loading…' : props.loaded ? 'Refresh list' : 'List snapshots'}
        </Button>
      </div>
      {props.error ? <p className="text-xs text-destructive">{props.error}</p> : null}
      {props.loaded && !props.error ? (
        props.objects.length === 0 ? (
          <EmptyLine>No snapshots in bucket yet.</EmptyLine>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border bg-background">
            {props.objects.map(obj => (
              <li
                key={obj.key}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
              >
                <span className="truncate font-mono text-foreground">{obj.key}</span>
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  {formatBytes(obj.size)}
                  {obj.lastModified ? ` · ${formatDateTime(new Date(obj.lastModified))}` : ''}
                </span>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  )
}

interface RekeySectionProps {
  readonly working: boolean
  readonly onRekey: (currentKey: string, newKey: string) => void
}

function RekeySection(props: RekeySectionProps) {
  const [currentKey, setCurrentKey] = useState('')
  const [newKey, setNewKey] = useState('')

  const handleRekey = (event: FormEvent) => {
    event.preventDefault()
    if (!currentKey || !newKey) return
    props.onRekey(currentKey, newKey)
  }

  return (
    <Section title="Rotate Encryption Key">
      <form
        className="flex flex-col gap-1 rounded-[10px] border border-border bg-card px-4 py-3 shadow-[var(--shadow-card)]"
        onSubmit={handleRekey}
      >
        <FieldRow id="rekey-current" label="Current key">
          <Input
            id="rekey-current"
            type="password"
            placeholder="Current encryption key"
            value={currentKey}
            onChange={e => setCurrentKey(e.target.value)}
          />
        </FieldRow>
        <FieldRow id="rekey-new" label="New key">
          <div className="flex gap-2">
            <Input
              id="rekey-new"
              className="font-mono"
              placeholder="New encryption key"
              value={newKey}
              onChange={e => setNewKey(e.target.value)}
            />
            <Button type="button" variant="outline" onClick={() => setNewKey(generateKey())}>
              <RefreshCw data-icon="inline-start" className="size-3.5" />
              Generate
            </Button>
          </div>
        </FieldRow>
        <div className="mt-3">
          <Button type="submit" disabled={props.working || !currentKey || !newKey}>
            <KeyRound data-icon="inline-start" />
            {props.working ? 'Rekeying…' : 'Rekey Database'}
          </Button>
        </div>
      </form>
    </Section>
  )
}

interface PasswordSectionProps {
  readonly working: boolean
  readonly onSubmit: (currentPassword: string, newPassword: string) => void
}

function PasswordSection(props: PasswordSectionProps) {
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')

  const handlePasswordChange = (event: FormEvent) => {
    event.preventDefault()
    if (!currentPassword || !newPassword) return
    props.onSubmit(currentPassword, newPassword)
  }

  return (
    <Section title="Dashboard Password">
      <form
        className="flex flex-col gap-1 rounded-[10px] border border-border bg-card px-4 py-3 shadow-[var(--shadow-card)]"
        onSubmit={handlePasswordChange}
      >
        <FieldRow id="pw-current" label="Current password">
          <Input
            id="pw-current"
            type="password"
            placeholder="Current password"
            value={currentPassword}
            onChange={e => setCurrentPassword(e.target.value)}
          />
        </FieldRow>
        <FieldRow id="pw-new" label="New password">
          <Input
            id="pw-new"
            type="password"
            placeholder="New password"
            value={newPassword}
            onChange={e => setNewPassword(e.target.value)}
          />
        </FieldRow>
        <div className="mt-3">
          <Button
            type="submit"
            variant="outline"
            disabled={props.working || !currentPassword || !newPassword}
          >
            {props.working ? 'Updating…' : 'Update Password'}
          </Button>
        </div>
      </form>
    </Section>
  )
}
