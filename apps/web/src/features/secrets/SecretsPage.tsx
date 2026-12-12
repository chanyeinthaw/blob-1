import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { MachineState } from '@typeonce/effect-machine-react'
import { Copy, Link2, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { type FormEvent, useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'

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
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { MachineAtoms } from '~/lib/runtime'
import { createPersistentMachineContext } from '~/lib/shellMachines'
import { matchCached, useChangeRefresh } from '~/lib/useBackgroundRefresh'
import { cn } from '~/lib/utils'

import { SecretsEvents, type SecretsInput, SecretsMachine } from './secretsMachine'
import { secretsPageAtom } from './secretsState'

const SecretsOwner = createPersistentMachineContext(
  'secrets',
  ({ input }: { readonly input: SecretsInput }) => MachineAtoms.make(SecretsMachine, input),
)

const SECRET_NAME = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/
const gridClassName = 'grid grid-cols-[minmax(0,1fr)_160px_56px] items-center gap-x-3'

function formatUpdatedAt(ts: number): string {
  return new Date(ts * 1000).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

export function SecretsPage() {
  const result = useAtomValue(secretsPageAtom)
  const retry = useAtomRefresh(secretsPageAtom)
  return matchCached(result, {
    onInitial: () => (
      <Page title="Secrets" width="wide">
        <EmptyLine>Loading…</EmptyLine>
      </Page>
    ),
    onFailure: failure => (
      <Page title="Secrets" width="wide">
        <PageError cause={failure.cause} onRetry={retry} />
      </Page>
    ),
    onSuccess: value => (
      <SecretsOwner.Provider input={value}>
        <SecretsContent />
      </SecretsOwner.Provider>
    ),
  })
}

function SecretsContent() {
  const machine = SecretsOwner.useMachine()
  const send = useAtomSet(machine.send)
  const refresh = useCallback(() => send(SecretsEvents.Refresh()), [send])

  useEffect(() => {
    refresh()
  }, [refresh])
  useChangeRefresh('secrets', refresh)

  return (
    <Page
      title="Secrets"
      width="wide"
      actions={
        <>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Refresh secrets"
                  onClick={refresh}
                >
                  <RefreshCw />
                </Button>
              }
            />
            <TooltipContent>Refresh</TooltipContent>
          </Tooltip>
          <Button type="button" onClick={() => send(SecretsEvents.OpenAdd())}>
            <Plus data-icon="inline-start" />
            Add secret
          </Button>
        </>
      }
    >
      <MachineState machine={machine} path="">
        {({ value, states }) => {
          const busy = states.Action.state.path !== 'Action.Idle'
          const addState = states.Add.state
          const addOpen = addState.path !== 'Add.Closed'
          const addSaving = addState.path === 'Add.Saving' || addState.path === 'Add.RequestingLink'
          const addError = addState.path === 'Add.Open' ? addState.value.error : null

          return (
            <>
              {value.linkUrl ? (
                <div className="mb-6 flex items-center gap-2 rounded-2xl border border-border bg-card px-4 py-3 text-xs shadow-xs">
                  <span className="font-medium text-muted-foreground">One-time link</span>
                  <code className="flex-1 truncate font-mono text-foreground">{value.linkUrl}</code>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      if (!value.linkUrl) return
                      void navigator.clipboard.writeText(value.linkUrl)
                      toast.success('Copied')
                    }}
                  >
                    <Copy data-icon="inline-start" className="size-3.5" />
                    Copy
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => send(SecretsEvents.DismissLink())}
                  >
                    Dismiss
                  </Button>
                </div>
              ) : null}

              {value.secrets.length === 0 ? (
                <EmptyLine>No secrets yet.</EmptyLine>
              ) : (
                <div>
                  <div
                    className={cn(
                      gridClassName,
                      'h-10 border-b border-border px-2 text-sm font-medium text-muted-foreground',
                    )}
                  >
                    <span>Name</span>
                    <span>Updated</span>
                    <span />
                  </div>
                  <ul className="flex flex-col divide-y">
                    {value.secrets.map(secret => (
                      <li
                        key={secret.name}
                        className={cn(gridClassName, 'min-h-12 px-2 py-2', tableRowHoverClassName)}
                      >
                        <span className="truncate font-mono text-sm font-medium text-foreground">
                          {secret.name}
                        </span>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {formatUpdatedAt(secret.updatedAt)}
                        </span>
                        <div className="flex justify-end">
                          <ConfirmDialog
                            tooltip="Delete secret"
                            trigger={
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                aria-label={`Delete ${secret.name}`}
                                disabled={busy}
                                className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                              >
                                <Trash2 />
                              </Button>
                            }
                            title={`Delete ${secret.name}?`}
                            detail="Extensions using this secret will no longer be able to read it."
                            confirmLabel="Delete"
                            onConfirm={() => send(SecretsEvents.Remove({ name: secret.name }))}
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <AddSecretDialog
                key={String(addOpen)}
                open={addOpen}
                saving={addSaving}
                error={addError}
                hasPublicUrl={Boolean(value.publicUrl)}
                onClose={() => send(SecretsEvents.CloseAdd())}
                onSave={(name, secretValue) =>
                  send(SecretsEvents.Save({ name, value: secretValue }))
                }
                onRequestLink={name => send(SecretsEvents.RequestLink({ name }))}
              />
            </>
          )
        }}
      </MachineState>
    </Page>
  )
}

interface AddSecretDialogProps {
  readonly open: boolean
  readonly saving: boolean
  readonly error: string | null
  readonly hasPublicUrl: boolean
  readonly onClose: () => void
  readonly onSave: (name: string, value: string) => void
  readonly onRequestLink: (name: string) => void
}

function AddSecretDialog(props: AddSecretDialogProps) {
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const [localError, setLocalError] = useState<string | null>(null)

  const trimmed = name.trim()
  const validName = trimmed !== '' && SECRET_NAME.test(trimmed)
  const displayError = localError ?? props.error

  const handleSave = (event: FormEvent) => {
    event.preventDefault()
    if (!validName) {
      setLocalError('Use letters, numbers, dots, underscores, or hyphens (no leading dot).')
      return
    }
    setLocalError(null)
    props.onSave(trimmed, value)
  }

  return (
    <Dialog open={props.open} onOpenChange={open => (!open ? props.onClose() : undefined)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add secret</DialogTitle>
        </DialogHeader>
        <form className="space-y-1" onSubmit={handleSave}>
          <FieldRow id="secret-name" label="Name">
            <Input
              id="secret-name"
              className="font-mono"
              placeholder="DISCORD_TOKEN"
              value={name}
              disabled={props.saving}
              onChange={e => setName(e.target.value)}
            />
          </FieldRow>
          <FieldRow id="secret-value" label="Value">
            <Input
              id="secret-value"
              type="password"
              placeholder="Paste secret value"
              value={value}
              disabled={props.saving}
              onChange={e => setValue(e.target.value)}
            />
          </FieldRow>
          {displayError ? <FieldError>{displayError}</FieldError> : null}
          <DialogFooter className="mt-4">
            {props.hasPublicUrl ? (
              <Button
                type="button"
                variant="outline"
                disabled={props.saving || !validName}
                onClick={() => props.onRequestLink(trimmed)}
              >
                <Link2 data-icon="inline-start" className="size-3.5" />
                One-time link
              </Button>
            ) : null}
            <Button type="button" variant="ghost" disabled={props.saving} onClick={props.onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={props.saving || !validName || !value}>
              {props.saving ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
