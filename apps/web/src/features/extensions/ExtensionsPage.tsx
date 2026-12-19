import type { ExtensionItem, ExtensionKind } from '@blob-1/contracts'
import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { MachineState } from '@typeonce/effect-machine-react'
import {
  Copy,
  Globe,
  KeyRound,
  Play,
  RefreshCw,
  RotateCw,
  Square,
  Terminal,
  Trash2,
} from 'lucide-react'
import { type FormEvent, useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'

import { ConfirmDialog } from '~/components/ConfirmDialog'
import {
  EmptyLine,
  FieldError,
  FieldRow,
  columnClassName,
  scrollClassName,
  PageError,
  tableRowHoverClassName,
} from '~/components/layout/Page'
import { Button } from '~/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '~/components/ui/dialog'
import { Input } from '~/components/ui/input'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '~/components/ui/sheet'
import { Switch } from '~/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '~/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { MachineAtoms } from '~/lib/runtime'
import { createPersistentMachineContext } from '~/lib/shellMachines'
import { matchCached, useChangeRefresh } from '~/lib/useBackgroundRefresh'
import { cn } from '~/lib/utils'

import { ExtensionsToolbar } from './ExtensionsToolbar'
import { ExtensionSecretsDialog } from './ExtensionSecretsDialog'
import { ExtensionsEvents, type ExtensionsInput, ExtensionsMachine } from './extensionsMachine'
import { extensionLogsAtomFor, extensionsPageAtom } from './extensionsState'

const ExtensionsOwner = createPersistentMachineContext(
  'extensions',
  ({ input }: { readonly input: ExtensionsInput }) => MachineAtoms.make(ExtensionsMachine, input),
)

const gridClassName = '@2xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)_118px_48px_156px]'

const toggleItemClassName =
  'h-full rounded-[6px] px-2.5 text-[12px] font-medium text-muted-foreground hover:bg-transparent hover:text-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-[var(--shadow-card)]'

function extensionDotClass(state: ExtensionItem['state']): string {
  if (state === 'ready' || state === 'online') return 'bg-ok'
  if (state === 'waiting_for_secrets') return 'bg-destructive'
  return 'bg-ring'
}

function extensionStateLabel(extension: ExtensionItem): string {
  if (extension.state === 'ready') return 'Ready'
  if (extension.state === 'waiting_for_secrets') return 'Needs secrets'
  if (extension.state === 'online') {
    return extension.tools.length > 0 ? `Online · ${extension.tools.length} tools` : 'Online'
  }
  if (extension.state === 'starting') return 'Starting…'
  if (extension.state === 'stopped') return 'Stopped'
  if (extension.state === 'disabled') return 'Disabled'
  return 'Offline'
}

interface ManagerProps {
  readonly filter: string
}
export function ExtensionsPage({ filter }: ManagerProps) {
  const result = useAtomValue(extensionsPageAtom)
  const retry = useAtomRefresh(extensionsPageAtom)
  return matchCached(result, {
    onInitial: () => (
      <div className="px-5">
        <EmptyLine>Loading…</EmptyLine>
      </div>
    ),
    onFailure: failure => <PageError cause={failure.cause} onRetry={retry} />,
    onSuccess: value => (
      <ExtensionsOwner.Provider input={value}>
        <div className={cn(scrollClassName, 'pt-2')}>
          <div className={columnClassName.wide}>
            <ExtensionsContent filter={filter} />
          </div>
        </div>
      </ExtensionsOwner.Provider>
    ),
  })
}

function ExtensionsContent({ filter }: ManagerProps) {
  const [query, setQuery] = useState(filter)
  const [running, setRunning] = useState(false)
  const machine = ExtensionsOwner.useMachine()
  const send = useAtomSet(machine.send)
  const refresh = useCallback(() => send(ExtensionsEvents.Refresh()), [send])
  const [logsTarget, setLogsTarget] = useState<string | null>(null)

  useEffect(() => {
    refresh()
  }, [refresh])
  useChangeRefresh('extensions', refresh)

  return (
    <MachineState machine={machine} path="">
      {({ value, states }) => {
        const live = value.extensions.filter(e => e.processRunning || e.connected)
        const visible = (running ? live : value.extensions).filter(e =>
          (e.id + ' ' + e.name).toLowerCase().includes(query.trim().toLowerCase()),
        )
        const busy = states.Action.state.path !== 'Action.Idle'
        const addState = states.Add.state
        const addOpen = addState.path !== 'Add.Closed'
        const addSaving = addState.path === 'Add.Submitting'
        const addError = addState.path === 'Add.Open' ? addState.value.error : null

        const secretsState = states.SecretsDialog.state
        const secretsExtension =
          secretsState.path === 'SecretsDialog.Closed' ? null : secretsState.value.extension
        const secretsSaving = secretsState.path === 'SecretsDialog.Submitting'
        const secretsError =
          secretsState.path === 'SecretsDialog.Open' ? secretsState.value.error : null

        return (
          <>
            <ExtensionsToolbar
              query={query}
              onQueryChange={setQuery}
              running={running}
              onRunningChange={setRunning}
              total={value.extensions.length}
              live={live.length}
              onRefresh={refresh}
              onAdd={() => send(ExtensionsEvents.OpenAdd())}
            />
            {value.mintedToken ? (
              <div className="mb-5 flex items-center gap-2 rounded-[10px] border border-border bg-card px-3.5 py-2.5 text-xs shadow-[var(--shadow-card)]">
                <span className="font-medium text-muted-foreground">
                  Token · {value.mintedToken.id}
                </span>
                <code className="flex-1 truncate font-mono text-foreground">
                  {value.mintedToken.token}
                </code>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    if (!value.mintedToken) return
                    void navigator.clipboard.writeText(value.mintedToken.token)
                    toast.success('Token copied')
                  }}
                >
                  <Copy data-icon="inline-start" className="size-3.5" />
                  Copy
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => send(ExtensionsEvents.DismissToken())}
                >
                  Dismiss
                </Button>
              </div>
            ) : null}

            {visible.length === 0 ? (
              <EmptyLine>
                {value.extensions.length ? 'No matching extensions.' : 'No extensions registered.'}
              </EmptyLine>
            ) : (
              <div className="@container">
                <div
                  className={cn(
                    'hidden h-9 items-center gap-x-3 border-b border-border px-2 text-[12px] font-medium text-muted-foreground @2xl:grid',
                    gridClassName,
                  )}
                >
                  <span>Extension</span>
                  <span>Runtime</span>
                  <span>Status</span>
                  <span className="text-right">HTTP</span>
                  <span />
                </div>
                <ul className="flex flex-col divide-y">
                  {visible.map(extension => (
                    <ExtensionRow
                      key={extension.id}
                      extension={extension}
                      disabled={busy}
                      onStart={() => send(ExtensionsEvents.Start({ id: extension.id }))}
                      onStop={() => send(ExtensionsEvents.Stop({ id: extension.id }))}
                      onRestart={() => send(ExtensionsEvents.Restart({ id: extension.id }))}
                      onRemove={() => send(ExtensionsEvents.Remove({ id: extension.id }))}
                      onToggleHttp={enabled =>
                        send(ExtensionsEvents.SetHttp({ id: extension.id, enabled }))
                      }
                      onRotateToken={() => send(ExtensionsEvents.RotateToken({ id: extension.id }))}
                      onOpenLogs={() => setLogsTarget(extension.id)}
                      onEditSecrets={() => send(ExtensionsEvents.OpenSecrets({ extension }))}
                    />
                  ))}
                </ul>
              </div>
            )}

            <RegisterExtensionDialog
              key={String(addOpen)}
              open={addOpen}
              saving={addSaving}
              error={addError}
              onClose={() => send(ExtensionsEvents.CloseAdd())}
              onSubmit={draft => send(ExtensionsEvents.SubmitAdd({ draft }))}
            />

            <ExtensionLogsSheet extensionId={logsTarget} onClose={() => setLogsTarget(null)} />

            {secretsExtension && (
              <ExtensionSecretsDialog
                key={secretsExtension.id}
                extension={secretsExtension}
                saving={secretsSaving}
                error={secretsError}
                onClose={() => send(ExtensionsEvents.CloseSecrets())}
                onSubmit={secrets => send(ExtensionsEvents.SubmitSecrets({ secrets }))}
              />
            )}
          </>
        )
      }}
    </MachineState>
  )
}

interface ExtensionRowProps {
  readonly extension: ExtensionItem
  readonly disabled: boolean
  readonly onStart: () => void
  readonly onStop: () => void
  readonly onRestart: () => void
  readonly onRemove: () => void
  readonly onToggleHttp: (enabled: boolean) => void
  readonly onRotateToken: () => void
  readonly onOpenLogs: () => void
  readonly onEditSecrets: () => void
}

function runtimeLabel(extension: ExtensionItem) {
  return extension.kind === 'ui'
    ? 'Mini App'
    : extension.kind === 'local'
      ? `${extension.command ?? ''} ${extension.args.join(' ')}`.trim()
      : extension.kind === 'thread'
        ? 'Thread · extension.mjs'
        : 'Remote (/ws/extension)'
}
function ExtensionRow(props: ExtensionRowProps) {
  const { extension } = props
  const target = runtimeLabel(extension)

  return (
    <li
      className={cn(
        'grid grid-cols-1 items-center gap-x-3 gap-y-2 px-2 py-2.5 @2xl:min-h-12 @2xl:py-2',
        gridClassName,
        tableRowHoverClassName,
      )}
    >
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          {extension.kind !== 'remote' ? (
            <Terminal className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <Globe className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate font-mono text-sm font-medium text-foreground">
            {extension.id}
          </span>
        </div>
        {extension.appError && <p className="text-xs text-destructive">{extension.appError}</p>}
        {extension.httpEnabled ? (
          <p className="truncate pl-5.5 font-mono text-[11px] text-muted-foreground">
            /e/{extension.id}/
          </p>
        ) : null}
      </div>

      <div className="min-w-0">
        <p className="truncate font-mono text-xs text-muted-foreground">{target}</p>
        {extension.missingSecrets.length > 0 ? (
          <p className="truncate text-[11px] text-destructive">
            Missing: {extension.missingSecrets.join(', ')}
          </p>
        ) : extension.unauthorizedSecrets.length > 0 ? (
          <p className="truncate text-[11px] text-destructive">
            Unauthorized: {extension.unauthorizedSecrets.join(', ')}
          </p>
        ) : null}
      </div>

      <div className="flex min-w-0 items-center gap-1.5 text-xs">
        <span
          aria-hidden="true"
          className={cn('size-1.5 shrink-0 rounded-full', extensionDotClass(extension.state))}
        />
        <span className="truncate text-muted-foreground">
          {extensionStateLabel(extension)}
          {extension.home && ' · Home'}
        </span>
      </div>

      <div className="flex items-center gap-2 @2xl:justify-end">
        {extension.kind !== 'ui' && (
          <>
            <span className="text-xs text-muted-foreground @2xl:hidden">HTTP</span>
            <Switch
              aria-label={`HTTP proxy for ${extension.id}`}
              checked={extension.httpEnabled}
              disabled={props.disabled}
              onCheckedChange={props.onToggleHttp}
            />
          </>
        )}
      </div>

      <div className="flex items-center justify-end gap-1">
        {extension.kind === 'ui' ? (
          <UiControl
            extension={extension}
            disabled={props.disabled}
            onStart={props.onStart}
            onStop={props.onStop}
          />
        ) : extension.kind !== 'remote' ? (
          <>
            {extension.processRunning ? (
              <>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Restart ${extension.id}`}
                        disabled={props.disabled}
                        onClick={props.onRestart}
                      >
                        <RotateCw />
                      </Button>
                    }
                  />
                  <TooltipContent>Restart</TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Stop ${extension.id}`}
                        disabled={props.disabled}
                        onClick={props.onStop}
                      >
                        <Square />
                      </Button>
                    }
                  />
                  <TooltipContent>Stop</TooltipContent>
                </Tooltip>
              </>
            ) : (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Start ${extension.id}`}
                      disabled={props.disabled}
                      onClick={props.onStart}
                    >
                      <Play />
                    </Button>
                  }
                />
                <TooltipContent>Start</TooltipContent>
              </Tooltip>
            )}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Logs for ${extension.id}`}
                    onClick={props.onOpenLogs}
                  >
                    <Terminal />
                  </Button>
                }
              />
              <TooltipContent>Logs</TooltipContent>
            </Tooltip>
          </>
        ) : (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Rotate token for ${extension.id}`}
                  disabled={props.disabled}
                  onClick={props.onRotateToken}
                >
                  <RefreshCw />
                </Button>
              }
            />
            <TooltipContent>Rotate token</TooltipContent>
          </Tooltip>
        )}

        {extension.kind !== 'ui' && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Secrets for ${extension.id}`}
                  disabled={props.disabled}
                  onClick={props.onEditSecrets}
                >
                  <KeyRound />
                </Button>
              }
            />
            <TooltipContent>Allowed secrets</TooltipContent>
          </Tooltip>
        )}

        <RemoveControl extension={extension} disabled={props.disabled} onRemove={props.onRemove} />
      </div>
    </li>
  )
}

interface RemoveControlProps extends Pick<
  ExtensionRowProps,
  'extension' | 'disabled' | 'onRemove'
> {}
function RemoveControl({ extension, disabled, onRemove }: RemoveControlProps) {
  if (extension.origin === 'builtin') return null
  return (
    <ConfirmDialog
      tooltip="Remove extension"
      trigger={
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={`Remove ${extension.id}`}
          disabled={disabled}
          className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
        >
          <Trash2 />
        </Button>
      }
      title={`Remove ${extension.id}?`}
      detail="Removes the registration and private KV store. Files and shared App KV stay on disk."
      confirmLabel="Remove"
      onConfirm={onRemove}
    />
  )
}

interface UiControlProps extends Pick<
  ExtensionRowProps,
  'extension' | 'disabled' | 'onStart' | 'onStop'
> {}
function UiControl({ extension, disabled, onStart, onStop }: UiControlProps) {
  return (
    <Button
      variant="ghost"
      size="xs"
      disabled={disabled}
      onClick={extension.enabled ? onStop : onStart}
    >
      {extension.enabled ? 'Disable' : 'Enable'}
    </Button>
  )
}

interface ExtensionDraft {
  id: string
  kind: ExtensionKind
  command?: string
  args?: ReadonlyArray<string>
  cwd?: string
  httpEnabled: boolean
  allowedSecrets: ReadonlyArray<string>
}

interface RegisterExtensionDialogProps {
  readonly open: boolean
  readonly saving: boolean
  readonly error: string | null
  readonly onClose: () => void
  readonly onSubmit: (draft: ExtensionDraft) => void
}

function RegisterExtensionDialog(props: RegisterExtensionDialogProps) {
  const [id, setId] = useState('')
  const [kind, setKind] = useState<ExtensionKind>('local')
  const [command, setCommand] = useState('')
  const [argsText, setArgsText] = useState('')
  const [cwd, setCwd] = useState('')
  const [secretsText, setSecretsText] = useState('')
  const [httpEnabled, setHttpEnabled] = useState(false)

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    const args = argsText.trim() ? argsText.trim().split(/\s+/) : []
    const allowedSecrets = secretsText
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
    const draft: ExtensionDraft = {
      id: id.trim(),
      kind,
      httpEnabled: kind !== 'ui' && httpEnabled,
      allowedSecrets: kind === 'ui' ? [] : allowedSecrets,
    }
    if (kind === 'local') {
      draft.command = command.trim()
      draft.args = args
      const trimmedCwd = cwd.trim()
      if (trimmedCwd) draft.cwd = trimmedCwd
    }
    props.onSubmit(draft)
  }

  return (
    <Dialog open={props.open} onOpenChange={open => (!open ? props.onClose() : undefined)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add extension</DialogTitle>
        </DialogHeader>
        <form className="space-y-1" onSubmit={handleSubmit}>
          <FieldRow id="ext-id" label="ID">
            <Input
              id="ext-id"
              className="font-mono"
              placeholder="discord"
              value={id}
              disabled={props.saving}
              onChange={e => setId(e.target.value)}
            />
          </FieldRow>
          <FieldRow labelId="ext-kind-label" label="Kind">
            <ToggleGroup
              aria-labelledby="ext-kind-label"
              spacing={1}
              value={[kind]}
              disabled={props.saving}
              onValueChange={values => {
                const next = values[0]
                if (next === 'local' || next === 'remote' || next === 'thread' || next === 'ui')
                  setKind(next)
              }}
              className="h-9 rounded-full bg-muted p-[3px] md:h-8"
            >
              <ToggleGroupItem value="ui" className={toggleItemClassName}>
                UI only
              </ToggleGroupItem>
              <ToggleGroupItem value="thread" className={toggleItemClassName}>
                Thread
              </ToggleGroupItem>
              <ToggleGroupItem value="local" className={toggleItemClassName}>
                Local
              </ToggleGroupItem>
              <ToggleGroupItem value="remote" className={toggleItemClassName}>
                Remote
              </ToggleGroupItem>
            </ToggleGroup>
          </FieldRow>
          {kind === 'local' ? (
            <>
              <FieldRow id="ext-cmd" label="Command">
                <Input
                  id="ext-cmd"
                  className="font-mono"
                  placeholder="node"
                  value={command}
                  disabled={props.saving}
                  onChange={e => setCommand(e.target.value)}
                />
              </FieldRow>
              <FieldRow id="ext-args" label="Args">
                <Input
                  id="ext-args"
                  className="font-mono"
                  placeholder="/examples/reference-extension/extension.mjs"
                  value={argsText}
                  disabled={props.saving}
                  onChange={e => setArgsText(e.target.value)}
                />
              </FieldRow>
              <FieldRow id="ext-cwd" label="Directory">
                <Input
                  id="ext-cwd"
                  className="font-mono"
                  placeholder="Optional (defaults to workspace)"
                  value={cwd}
                  disabled={props.saving}
                  onChange={e => setCwd(e.target.value)}
                />
              </FieldRow>
            </>
          ) : null}
          {kind !== 'ui' && (
            <>
              <FieldRow id="ext-secrets" label="Secrets">
                <Input
                  id="ext-secrets"
                  className="font-mono"
                  placeholder="Optional comma-separated names"
                  value={secretsText}
                  disabled={props.saving}
                  onChange={e => setSecretsText(e.target.value)}
                />
              </FieldRow>
              <FieldRow labelId="ext-http-label" label="HTTP proxy">
                <div className="flex items-center gap-2.5">
                  <Switch
                    aria-labelledby="ext-http-label"
                    checked={httpEnabled}
                    disabled={props.saving}
                    onCheckedChange={setHttpEnabled}
                  />
                  <span className="font-mono text-xs text-muted-foreground">
                    /e/{id.trim() || '<id>'}/
                  </span>
                </div>
              </FieldRow>
            </>
          )}
          {props.error ? <FieldError>{props.error}</FieldError> : null}
          <DialogFooter className="mt-4">
            <Button type="button" variant="ghost" disabled={props.saving} onClick={props.onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={props.saving || !id.trim() || (kind === 'local' && !command.trim())}
            >
              {props.saving ? 'Adding…' : 'Add'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

interface ExtensionLogsSheetProps {
  readonly extensionId: string | null
  readonly onClose: () => void
}

function ExtensionLogsSheet(props: ExtensionLogsSheetProps) {
  return (
    <Sheet
      open={props.extensionId !== null}
      onOpenChange={open => (!open ? props.onClose() : undefined)}
    >
      <SheetContent className="w-full max-w-[36rem] p-0">
        {props.extensionId ? <ExtensionLogsBody extensionId={props.extensionId} /> : null}
      </SheetContent>
    </Sheet>
  )
}

interface ExtensionLogsBodyProps {
  readonly extensionId: string
}

function ExtensionLogsContent(props: ExtensionLogsBodyProps) {
  const atom = extensionLogsAtomFor(props.extensionId)
  const result = useAtomValue(atom)
  const refresh = useAtomRefresh(atom)

  return matchCached(result, {
    onInitial: () => <EmptyLine>Loading…</EmptyLine>,
    onFailure: failure => <PageError cause={failure.cause} onRetry={refresh} />,
    onSuccess: value =>
      value.lines.length === 0 ? (
        <EmptyLine>No logs yet.</EmptyLine>
      ) : (
        <pre className="rounded-xl border border-border bg-muted/50 p-3 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap">
          {value.lines.join('\n')}
        </pre>
      ),
  })
}

function ExtensionLogsBody(props: ExtensionLogsBodyProps) {
  const refresh = useAtomRefresh(extensionLogsAtomFor(props.extensionId))

  return (
    <>
      <SheetHeader className="border-b border-border pr-12">
        <div className="flex items-center justify-between gap-2">
          <SheetTitle className="font-mono text-base">Logs · {props.extensionId}</SheetTitle>
          <Button type="button" variant="outline" size="xs" onClick={refresh}>
            <RefreshCw data-icon="inline-start" className="size-3" />
            Refresh
          </Button>
        </div>
        <SheetDescription>
          Recent stdout and stderr lines from the extension process.
        </SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <ExtensionLogsContent extensionId={props.extensionId} />
      </div>
    </>
  )
}
