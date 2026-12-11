import type { Provider, ProviderApi } from '@blob-1/contracts'
import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { AtomMachine } from '@typeonce/effect-machine/reactivity'
import { MachineState, useMachineResult } from '@typeonce/effect-machine-react'
import { AsyncResult } from 'effect/reactivity'
import { KeyRound, Plus, Trash2 } from 'lucide-react'
import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from 'react'

import { ConfirmDialog } from '~/components/ConfirmDialog.tsx'
import {
  EmptyLine,
  FieldError,
  FieldRow,
  PageError,
  tableRowHoverClassName,
} from '~/components/layout/Page.tsx'
import { SplitDetail } from '~/components/layout/SplitPage.tsx'
import { Button } from '~/components/ui/button.tsx'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '~/components/ui/dialog.tsx'
import { Input } from '~/components/ui/input.tsx'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select.tsx'
import { MachineAtoms } from '~/lib/runtime.ts'
import { createPersistentMachineContext } from '~/lib/shellMachines.tsx'
import { matchCached, useChangeRefresh } from '~/lib/useBackgroundRefresh.ts'
import { cn } from '~/lib/utils.ts'

import { ProvidersEvents, ProvidersMachine } from './providersMachine.ts'
import { providersAtom } from './settingsState.ts'

const ProvidersOwner = createPersistentMachineContext(
  'settings-providers',
  ({ input }: { readonly input: { providers: ReadonlyArray<Provider> } }) =>
    MachineAtoms.make(ProvidersMachine, input),
)

const apiLabels = {
  responses: 'Responses',
  completions: 'Chat Completions',
  'opencode-go': 'OpenCode Go',
  decision: 'Decision',
} satisfies Record<ProviderApi, string>

const apiOptions: ReadonlyArray<{ readonly value: ProviderApi; readonly label: string }> = [
  { value: 'responses', label: apiLabels.responses },
  { value: 'completions', label: apiLabels.completions },
  { value: 'opencode-go', label: apiLabels['opencode-go'] },
  { value: 'decision', label: apiLabels.decision },
]

const gridClassName = 'sm:grid-cols-[minmax(0,0.8fr)_136px_minmax(0,1fr)_82px_76px_72px]'

export function ProvidersPage() {
  const result = useAtomValue(providersAtom)
  const retry = useAtomRefresh(providersAtom)

  return matchCached(result, {
    onInitial: () => (
      <ProvidersFrame>
        <EmptyLine>Loading…</EmptyLine>
      </ProvidersFrame>
    ),
    onFailure: failure => (
      <ProvidersFrame>
        <PageError cause={failure.cause} onRetry={retry} />
      </ProvidersFrame>
    ),
    onSuccess: providers => (
      <ProvidersOwner.Provider input={{ providers }}>
        <ProvidersContent />
      </ProvidersOwner.Provider>
    ),
  })
}

function ProvidersFrame(props: { readonly actions?: ReactNode; readonly children: ReactNode }) {
  return (
    <SplitDetail
      title="Providers"
      isListView={false}
      backTo="/"
      backLabel="Chat"
      width="wide"
      {...(props.actions !== undefined ? { actions: props.actions } : {})}
    >
      {props.children}
    </SplitDetail>
  )
}

function ProvidersContent() {
  const machine = ProvidersOwner.useMachine()
  const send = useAtomSet(machine.send)
  const refresh = useCallback(() => send(ProvidersEvents.Refresh()), [send])
  useEffect(() => refresh(), [refresh])
  useChangeRefresh('providers', refresh)
  const [adding, setAdding] = useState(false)

  return (
    <ProvidersFrame
      actions={
        <Button
          type="button"
          size="sm"
          onClick={() => {
            send(ProvidersEvents.ClearError())
            setAdding(true)
          }}
        >
          <Plus data-icon="inline-start" />
          Add provider
        </Button>
      }
    >
      <ProvidersList />
      <MachineState machine={machine} path="">
        {({ value }) =>
          adding ? (
            <AddProviderDialog
              open
              error={value.error}
              completedSeq={value.completedSeq}
              onClose={() => setAdding(false)}
            />
          ) : null
        }
      </MachineState>
    </ProvidersFrame>
  )
}

function ProvidersList() {
  const machine = ProvidersOwner.useMachine()
  const send = useAtomSet(machine.send)
  const busy = AsyncResult.getOrElse(
    useMachineResult(AtomMachine.matches(machine, 'Action.Working')),
    () => false,
  )
  const [keyProvider, setKeyProvider] = useState<string | null>(null)

  return (
    <MachineState machine={machine} path="">
      {({ value }) => (
        <>
          {value.providers.length === 0 ? (
            <EmptyLine>No providers yet.</EmptyLine>
          ) : (
            <div>
              <div
                className={cn(
                  'hidden h-10 items-center gap-x-3 border-b border-border px-2 text-sm font-medium text-muted-foreground sm:grid',
                  gridClassName,
                )}
              >
                <span>Provider</span>
                <span>API</span>
                <span>Base URL</span>
                <span>Key</span>
                <span className="text-right">Models</span>
                <span />
              </div>
              <ul className="flex flex-col divide-y">
                {value.providers.map(provider => (
                  <ProviderRow
                    key={provider.id}
                    provider={provider}
                    busy={busy}
                    onEditKey={() => {
                      send(ProvidersEvents.ClearError())
                      setKeyProvider(provider.id)
                    }}
                  />
                ))}
              </ul>
            </div>
          )}
          {value.error === null ? null : <FieldError>{value.error}</FieldError>}
          {keyProvider === null ? null : (
            <ReplaceKeyDialog
              providerId={keyProvider}
              error={value.error}
              completedSeq={value.completedSeq}
              onClose={() => setKeyProvider(null)}
            />
          )}
        </>
      )}
    </MachineState>
  )
}

function ProviderRow(props: {
  readonly provider: Provider
  readonly busy: boolean
  readonly onEditKey: () => void
}) {
  const machine = ProvidersOwner.useMachine()
  const send = useAtomSet(machine.send)
  const { provider } = props

  return (
    <li
      className={cn(
        'grid grid-cols-1 items-center gap-x-3 gap-y-2 px-2 py-3 sm:min-h-12 sm:py-2',
        tableRowHoverClassName,
        gridClassName,
      )}
    >
      <span className="min-w-0 truncate font-medium">{provider.id}</span>
      <span className="text-sm text-muted-foreground">{apiLabels[provider.api]}</span>
      <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
        {provider.baseUrl}
      </span>
      <span className="text-sm text-muted-foreground">
        {provider.apiKey === 'set' ? 'Set' : 'Missing'}
      </span>
      <span className="text-sm text-muted-foreground tabular-nums sm:text-right">
        {provider.modelCount}
      </span>
      <span className="flex justify-end gap-1">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={`Replace key for ${provider.id}`}
          disabled={props.busy}
          onClick={props.onEditKey}
        >
          <KeyRound />
        </Button>
        <ConfirmDialog
          trigger={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove ${provider.id}`}
              disabled={props.busy}
            >
              <Trash2 />
            </Button>
          }
          title={`Remove ${provider.id}?`}
          confirmLabel="Remove"
          onConfirm={() => send(ProvidersEvents.Remove({ id: provider.id }))}
        />
      </span>
    </li>
  )
}

function useCloseOnCompleted(completedSeq: number, error: string | null, onClose: () => void) {
  const [submittedAt, setSubmittedAt] = useState<number | null>(null)
  useEffect(() => {
    if (submittedAt !== null && completedSeq > submittedAt && error === null) onClose()
  }, [completedSeq, error, onClose, submittedAt])
  return { submittedAt, setSubmittedAt }
}

function AddProviderDialog(props: {
  readonly open: boolean
  readonly error: string | null
  readonly completedSeq: number
  readonly onClose: () => void
}) {
  const machine = ProvidersOwner.useMachine()
  const send = useAtomSet(machine.send)
  const busy = AsyncResult.getOrElse(
    useMachineResult(AtomMachine.matches(machine, 'Action.Working')),
    () => false,
  )
  const [draft, setDraft] = useState<{
    readonly id: string
    readonly api: ProviderApi
    readonly baseUrl: string
    readonly apiKey: string
    readonly models: string
  }>({
    id: '',
    api: 'responses',
    baseUrl: '',
    apiKey: '',
    models: '',
  })
  const { setSubmittedAt } = useCloseOnCompleted(props.completedSeq, props.error, props.onClose)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setSubmittedAt(props.completedSeq)
    send(
      ProvidersEvents.Add({
        id: draft.id.trim(),
        api: draft.api,
        baseUrl: draft.baseUrl.trim(),
        apiKey: draft.apiKey.trim() === '' ? null : draft.apiKey,
        models: draft.models.split(/[\s,]+/).filter(model => model !== ''),
      }),
    )
  }

  return (
    <Dialog open={props.open} onOpenChange={open => (!open ? props.onClose() : undefined)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add provider</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-1">
          <FieldRow id="provider-id" label="ID">
            <Input
              id="provider-id"
              value={draft.id}
              onChange={event => setDraft({ ...draft, id: event.target.value })}
            />
          </FieldRow>
          <FieldRow id="provider-api" label="API">
            <Select
              value={draft.api}
              items={apiOptions}
              onValueChange={api => api !== null && setDraft({ ...draft, api })}
            >
              <SelectTrigger id="provider-api" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {apiOptions.map(option => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </FieldRow>
          <FieldRow id="provider-base-url" label="Base URL">
            <Input
              id="provider-base-url"
              className="font-mono"
              value={draft.baseUrl}
              onChange={event => setDraft({ ...draft, baseUrl: event.target.value })}
            />
          </FieldRow>
          <FieldRow id="provider-key" label="API key">
            <Input
              id="provider-key"
              type="password"
              value={draft.apiKey}
              onChange={event => setDraft({ ...draft, apiKey: event.target.value })}
            />
          </FieldRow>
          <FieldRow id="provider-models" label="Models">
            <Input
              id="provider-models"
              placeholder="model-a model-b"
              value={draft.models}
              onChange={event => setDraft({ ...draft, models: event.target.value })}
            />
          </FieldRow>
          {props.error === null ? null : <FieldError>{props.error}</FieldError>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={props.onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={busy || draft.id.trim() === '' || draft.baseUrl.trim() === ''}
            >
              Add
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function ReplaceKeyDialog(props: {
  readonly providerId: string
  readonly error: string | null
  readonly completedSeq: number
  readonly onClose: () => void
}) {
  const machine = ProvidersOwner.useMachine()
  const send = useAtomSet(machine.send)
  const busy = AsyncResult.getOrElse(
    useMachineResult(AtomMachine.matches(machine, 'Action.Working')),
    () => false,
  )
  const [key, setKey] = useState('')
  const { setSubmittedAt } = useCloseOnCompleted(props.completedSeq, props.error, props.onClose)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setSubmittedAt(props.completedSeq)
    send(ProvidersEvents.SetKey({ id: props.providerId, apiKey: key.trim() === '' ? null : key }))
  }

  return (
    <Dialog open onOpenChange={open => (!open ? props.onClose() : undefined)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Replace API key</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit}>
          <FieldRow id="replacement-key" label="API key">
            <Input
              id="replacement-key"
              type="password"
              value={key}
              onChange={event => setKey(event.target.value)}
            />
          </FieldRow>
          {props.error === null ? null : <FieldError>{props.error}</FieldError>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={props.onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
