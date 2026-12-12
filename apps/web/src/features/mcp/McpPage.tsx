import type { McpServerStatus } from '@blob-1/contracts'
import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { MachineState } from '@typeonce/effect-machine-react'
import { ExternalLink, Link2, LogOut, Plus, RefreshCw, Terminal, Trash2 } from 'lucide-react'
import { type FormEvent, useCallback, useEffect, useState } from 'react'

import { ConfirmDialog } from '~/components/ConfirmDialog'
import {
  EmptyLine,
  FieldError,
  FieldRow,
  Page,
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
import { Switch } from '~/components/ui/switch'
import { Textarea } from '~/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '~/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { MachineAtoms } from '~/lib/runtime'
import { createPersistentMachineContext } from '~/lib/shellMachines'
import { matchCached, useChangeRefresh } from '~/lib/useBackgroundRefresh'
import { cn } from '~/lib/utils'

import { McpEvents, type McpInput, McpMachine } from './mcpMachine'
import { mcpPageAtom } from './mcpState'

const McpOwner = createPersistentMachineContext('mcp', ({ input }: { readonly input: McpInput }) =>
  MachineAtoms.make(McpMachine, input),
)

const gridClassName = 'sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)_148px_48px_124px]'

const toggleItemClassName =
  'h-full rounded-full px-3 text-muted-foreground hover:bg-transparent hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm'

function mcpDotClass(status: string): string {
  if (status === 'connected') return 'bg-ok'
  if (status === 'error' || status === 'needs-login') return 'bg-destructive'
  return 'bg-ring'
}

function mcpStatusLabel(server: McpServerStatus): string {
  if (!server.enabled || server.status === 'disconnected') return 'Disabled'
  if (server.status === 'connected') {
    if (server.toolCount === undefined) return 'Connected'
    return `Connected · ${server.toolCount} ${server.toolCount === 1 ? 'tool' : 'tools'}`
  }
  if (server.status === 'connecting') return 'Connecting…'
  if (server.status === 'idle') return 'Standby'
  if (server.status === 'needs-login') return 'Needs sign-in'
  return 'Error'
}

function needsOauth(server: McpServerStatus): boolean {
  return (
    server.enabled &&
    server.transport === 'http' &&
    (server.status === 'needs-login' || (server.auth === 'oauth' && server.status !== 'connected'))
  )
}

function parseKeyValues(raw: string, separator: '=' | ':'): Record<string, string> | null {
  const result: Record<string, string> = {}
  const lines = raw
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
  for (const line of lines) {
    const idx = line.indexOf(separator)
    if (idx <= 0) return null
    const key = line.slice(0, idx).trim()
    const val = line.slice(idx + 1).trim()
    if (!key) return null
    result[key] = val
  }
  return result
}

interface ProbePollerProps {
  readonly active: boolean
  readonly onRefresh: () => void
}

function McpProbePoller(props: ProbePollerProps) {
  const { active, onRefresh } = props
  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(onRefresh, 1500)
    return () => window.clearInterval(timer)
  }, [active, onRefresh])
  return null
}

export function McpPage() {
  const result = useAtomValue(mcpPageAtom)
  const retry = useAtomRefresh(mcpPageAtom)
  return matchCached(result, {
    onInitial: () => (
      <Page title="MCP" width="wide">
        <EmptyLine>Loading…</EmptyLine>
      </Page>
    ),
    onFailure: failure => (
      <Page title="MCP" width="wide">
        <PageError cause={failure.cause} onRetry={retry} />
      </Page>
    ),
    onSuccess: value => (
      <McpOwner.Provider input={value}>
        <McpContent />
      </McpOwner.Provider>
    ),
  })
}

function McpContent() {
  const machine = McpOwner.useMachine()
  const send = useAtomSet(machine.send)
  const refresh = useCallback(() => send(McpEvents.Refresh()), [send])

  useEffect(() => {
    refresh()
  }, [refresh])
  useChangeRefresh('mcp', refresh)

  return (
    <Page
      title="MCP"
      width="wide"
      actions={
        <>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Refresh servers"
                  onClick={() => send(McpEvents.Reconnect({}))}
                >
                  <RefreshCw />
                </Button>
              }
            />
            <TooltipContent>Refresh servers</TooltipContent>
          </Tooltip>
          <Button type="button" onClick={() => send(McpEvents.OpenAdd())}>
            <Plus data-icon="inline-start" />
            Add server
          </Button>
        </>
      }
    >
      <MachineState machine={machine} path="">
        {({ value, states }) => {
          const busy = states.Action.state.path !== 'Action.Idle'
          const addState = states.Add.state
          const addOpen = addState.path !== 'Add.Closed'
          const addSaving = addState.path === 'Add.Submitting'
          const addError = addState.path === 'Add.Open' ? addState.value.error : null
          const hasProbing = value.servers.some(
            server =>
              server.enabled && (server.status === 'connecting' || server.status === 'idle'),
          )

          return (
            <>
              <McpProbePoller active={hasProbing} onRefresh={refresh} />
              {value.servers.length === 0 ? (
                <EmptyLine>No MCP servers yet.</EmptyLine>
              ) : (
                <div>
                  <div
                    className={cn(
                      'hidden h-10 items-center gap-x-3 border-b border-border px-2 text-sm font-medium text-muted-foreground sm:grid',
                      gridClassName,
                    )}
                  >
                    <span>Server</span>
                    <span>Target</span>
                    <span>Status</span>
                    <span className="text-right">On</span>
                    <span />
                  </div>
                  <ul className="flex flex-col divide-y">
                    {value.servers.map(server => (
                      <McpRow
                        key={server.id}
                        server={server}
                        disabled={busy}
                        onToggle={enabled => send(McpEvents.SetEnabled({ id: server.id, enabled }))}
                        onReconnect={() => send(McpEvents.Reconnect({ id: server.id }))}
                        onLogout={() => send(McpEvents.Logout({ id: server.id }))}
                        onRemove={() => send(McpEvents.Remove({ id: server.id }))}
                      />
                    ))}
                  </ul>
                </div>
              )}

              <AddMcpDialog
                key={String(addOpen)}
                open={addOpen}
                saving={addSaving}
                error={addError}
                onClose={() => send(McpEvents.CloseAdd())}
                onSubmit={draft => send(McpEvents.SubmitAdd({ draft }))}
              />
            </>
          )
        }}
      </MachineState>
    </Page>
  )
}

interface McpRowProps {
  readonly server: McpServerStatus
  readonly disabled: boolean
  readonly onToggle: (enabled: boolean) => void
  readonly onReconnect: () => void
  readonly onLogout: () => void
  readonly onRemove: () => void
}

function McpRow(props: McpRowProps) {
  const { server } = props
  const target = server.url ?? `${server.command ?? ''} ${(server.args ?? []).join(' ')}`.trim()
  return (
    <li
      className={cn(
        'grid grid-cols-1 items-center gap-x-3 gap-y-2 px-2 py-2.5 sm:min-h-12 sm:py-2',
        gridClassName,
        tableRowHoverClassName,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {server.transport === 'http' ? (
          <Link2 className="size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <Terminal className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="truncate font-mono text-sm font-medium text-foreground">{server.id}</span>
      </div>
      <div className="min-w-0">
        <p className="truncate font-mono text-xs text-muted-foreground">{target}</p>
        {server.error ? (
          <p role="alert" className="mt-0.5 truncate text-xs text-destructive">
            {server.error}
          </p>
        ) : null}
      </div>
      <div className="flex min-w-0 items-center gap-1.5 text-xs">
        <span
          aria-hidden="true"
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            server.enabled ? mcpDotClass(server.status) : 'bg-ring',
          )}
        />
        <span className="truncate text-muted-foreground">{mcpStatusLabel(server)}</span>
      </div>
      <div className="flex sm:justify-end">
        <Switch
          aria-label={`Enable ${server.id}`}
          checked={server.enabled}
          disabled={props.disabled}
          onCheckedChange={props.onToggle}
        />
      </div>
      <div className="flex items-center justify-end gap-1">
        {needsOauth(server) ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Sign in to ${server.id}`}
                  onClick={() => {
                    window.location.href = `/api/mcp/login?server=${encodeURIComponent(server.id)}`
                  }}
                >
                  <ExternalLink />
                </Button>
              }
            />
            <TooltipContent>OAuth login</TooltipContent>
          </Tooltip>
        ) : server.transport === 'http' &&
          server.auth === 'oauth' &&
          server.status === 'connected' ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Clear OAuth token for ${server.id}`}
                  disabled={props.disabled}
                  onClick={props.onLogout}
                >
                  <LogOut />
                </Button>
              }
            />
            <TooltipContent>Sign out</TooltipContent>
          </Tooltip>
        ) : null}
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Reconnect ${server.id}`}
                disabled={props.disabled}
                onClick={props.onReconnect}
              >
                <RefreshCw />
              </Button>
            }
          />
          <TooltipContent>Reconnect</TooltipContent>
        </Tooltip>
        <ConfirmDialog
          tooltip="Remove server"
          trigger={
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Remove ${server.id}`}
              disabled={props.disabled}
              className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            >
              <Trash2 />
            </Button>
          }
          title={`Remove ${server.id}?`}
          detail="Its configuration and OAuth credentials will be deleted."
          confirmLabel="Remove"
          onConfirm={props.onRemove}
        />
      </div>
    </li>
  )
}

interface McpDraft {
  id: string
  transport: 'http' | 'stdio'
  url?: string
  headers?: Record<string, string>
  command?: string
  args?: ReadonlyArray<string>
  env?: Record<string, string>
}

interface AddMcpDialogProps {
  readonly open: boolean
  readonly saving: boolean
  readonly error: string | null
  readonly onClose: () => void
  readonly onSubmit: (draft: McpDraft) => void
}

function AddMcpDialog(props: AddMcpDialogProps) {
  const [id, setId] = useState('')
  const [transport, setTransport] = useState<'http' | 'stdio'>('http')
  const [url, setUrl] = useState('')
  const [headersText, setHeadersText] = useState('')
  const [command, setCommand] = useState('')
  const [argsText, setArgsText] = useState('')
  const [envText, setEnvText] = useState('')
  const [localError, setLocalError] = useState<string | null>(null)

  const displayError = localError ?? props.error

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    setLocalError(null)
    if (transport === 'http') {
      const draft: McpDraft = { id: id.trim(), transport: 'http', url: url.trim() }
      if (headersText.trim()) {
        const headers = parseKeyValues(headersText, ':')
        if (headers === null) {
          setLocalError('Headers must be one "Name: Value" per line.')
          return
        }
        draft.headers = headers
      }
      props.onSubmit(draft)
      return
    }
    const draft: McpDraft = { id: id.trim(), transport: 'stdio', command: command.trim() }
    if (argsText.trim()) {
      draft.args = argsText.trim().split(/\s+/)
    }
    if (envText.trim()) {
      const env = parseKeyValues(envText, '=')
      if (env === null) {
        setLocalError('Env vars must be one "KEY=VALUE" per line.')
        return
      }
      draft.env = env
    }
    props.onSubmit(draft)
  }

  return (
    <Dialog open={props.open} onOpenChange={open => (!open ? props.onClose() : undefined)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add MCP server</DialogTitle>
        </DialogHeader>
        <form className="space-y-1" onSubmit={handleSubmit}>
          <FieldRow id="mcp-id" label="ID">
            <Input
              id="mcp-id"
              className="font-mono"
              placeholder="linear"
              value={id}
              disabled={props.saving}
              onChange={e => setId(e.target.value)}
            />
          </FieldRow>
          <FieldRow labelId="mcp-transport-label" label="Transport">
            <ToggleGroup
              aria-labelledby="mcp-transport-label"
              spacing={1}
              value={[transport]}
              disabled={props.saving}
              onValueChange={values => {
                const next = values[0]
                if (next === 'http' || next === 'stdio') setTransport(next)
              }}
              className="h-9 rounded-full bg-muted p-[3px] md:h-8"
            >
              <ToggleGroupItem value="http" className={toggleItemClassName}>
                HTTP
              </ToggleGroupItem>
              <ToggleGroupItem value="stdio" className={toggleItemClassName}>
                Stdio
              </ToggleGroupItem>
            </ToggleGroup>
          </FieldRow>
          {transport === 'http' ? (
            <>
              <FieldRow id="mcp-url" label="URL">
                <Input
                  id="mcp-url"
                  className="font-mono"
                  placeholder="https://mcp.example.com/mcp"
                  value={url}
                  disabled={props.saving}
                  onChange={e => setUrl(e.target.value)}
                />
              </FieldRow>
              <FieldRow id="mcp-headers" label="Headers">
                <Textarea
                  id="mcp-headers"
                  rows={2}
                  className="font-mono text-xs"
                  placeholder="Optional (Name: Value per line)"
                  value={headersText}
                  disabled={props.saving}
                  onChange={e => setHeadersText(e.target.value)}
                />
              </FieldRow>
            </>
          ) : (
            <>
              <FieldRow id="mcp-cmd" label="Command">
                <Input
                  id="mcp-cmd"
                  className="font-mono"
                  placeholder="npx"
                  value={command}
                  disabled={props.saving}
                  onChange={e => setCommand(e.target.value)}
                />
              </FieldRow>
              <FieldRow id="mcp-args" label="Args">
                <Input
                  id="mcp-args"
                  className="font-mono"
                  placeholder="-y @modelcontextprotocol/server-..."
                  value={argsText}
                  disabled={props.saving}
                  onChange={e => setArgsText(e.target.value)}
                />
              </FieldRow>
              <FieldRow id="mcp-env" label="Env">
                <Textarea
                  id="mcp-env"
                  rows={2}
                  className="font-mono text-xs"
                  placeholder="Optional (KEY=VALUE per line)"
                  value={envText}
                  disabled={props.saving}
                  onChange={e => setEnvText(e.target.value)}
                />
              </FieldRow>
            </>
          )}
          {displayError ? <FieldError>{displayError}</FieldError> : null}
          <DialogFooter className="mt-4">
            <Button type="button" variant="ghost" disabled={props.saving} onClick={props.onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={
                props.saving || !id.trim() || (transport === 'http' ? !url.trim() : !command.trim())
              }
            >
              {props.saving ? 'Adding…' : 'Add'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
