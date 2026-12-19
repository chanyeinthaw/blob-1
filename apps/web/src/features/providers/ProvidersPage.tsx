import type { ProviderApi, ProviderItem } from '@blob-1/contracts'
import { KeyRound, RefreshCw, Trash2 } from 'lucide-react'
import { type FormEvent, useState } from 'react'

import { ConfirmDialog } from '~/components/ConfirmDialog'
import { EmptyLine, FieldError, FieldRow, tableRowHoverClassName } from '~/components/layout/Page'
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { cn } from '~/lib/utils'

const API_LABELS = {
  responses: 'Responses',
  completions: 'Chat Completions',
  'opencode-go': 'OpenCode Go',
  decision: 'Decision',
} satisfies Record<ProviderApi, string>

const API_OPTIONS: ReadonlyArray<ProviderApi> = [
  'responses',
  'completions',
  'opencode-go',
  'decision',
]

const apiItems = API_OPTIONS.map(value => ({ value, label: API_LABELS[value] }))

function isProviderApi(value: string): value is ProviderApi {
  return (
    value === 'responses' ||
    value === 'completions' ||
    value === 'opencode-go' ||
    value === 'decision'
  )
}

const gridClassName = '@2xl:grid-cols-[minmax(0,0.8fr)_160px_minmax(0,1.1fr)_72px_58px_92px]'

export interface ProvidersTableProps {
  readonly providers: ReadonlyArray<ProviderItem>
  readonly refreshingId: string | null
  readonly busy: boolean
  readonly onChangeApi: (id: string, api: ProviderApi) => void
  readonly onRefresh: (id: string) => void
  readonly onEditKey: (provider: ProviderItem) => void
  readonly onRemove: (id: string) => void
}

export function ProvidersTable(props: ProvidersTableProps) {
  if (props.providers.length === 0) {
    return <EmptyLine>No providers yet.</EmptyLine>
  }

  return (
    <div className="@container">
      <div
        className={cn(
          'hidden h-9 items-center gap-x-3 border-b border-border text-[12px] font-medium text-muted-foreground @2xl:grid',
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
        {props.providers.map(provider => (
          <li
            key={provider.id}
            className={cn(
              '-mx-2 grid grid-cols-1 items-center gap-x-3 gap-y-2 rounded-[6px] px-2 py-2 @2xl:min-h-11 @2xl:py-1.5',
              gridClassName,
              tableRowHoverClassName,
            )}
          >
            <span className="truncate font-mono text-sm font-medium text-foreground">
              {provider.id}
            </span>
            <Select
              items={apiItems}
              value={provider.api}
              disabled={props.busy}
              onValueChange={v => {
                if (v && isProviderApi(v) && v !== provider.api) {
                  props.onChangeApi(provider.id, v)
                }
              }}
            >
              <SelectTrigger
                aria-label={`API for ${provider.id}`}
                size="sm"
                className="h-7 w-full text-xs"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {API_OPTIONS.map(option => (
                  <SelectItem key={option} value={option}>
                    {API_LABELS[option]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <span className="truncate font-mono text-xs text-muted-foreground">
              {provider.baseUrl}
            </span>
            <span className="inline-flex items-center gap-1.5 text-xs">
              <span
                aria-hidden="true"
                className={cn(
                  'size-1.5 rounded-full',
                  provider.apiKey === 'set' ? 'bg-ok' : 'bg-ring',
                )}
              />
              <span className="text-muted-foreground">
                {provider.apiKey === 'set' ? 'Set' : 'Missing'}
              </span>
            </span>
            <span className="text-xs text-muted-foreground tabular-nums @2xl:text-right">
              {provider.modelCount}
              <span className="@2xl:hidden"> models</span>
            </span>
            <div className="flex items-center justify-end gap-1">
              {provider.api === 'decision' ? null : (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Refresh models for ${provider.id}`}
                        disabled={props.refreshingId === provider.id || props.busy}
                        onClick={() => props.onRefresh(provider.id)}
                      >
                        <RefreshCw />
                      </Button>
                    }
                  />
                  <TooltipContent>Refresh models</TooltipContent>
                </Tooltip>
              )}
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Edit API key for ${provider.id}`}
                      disabled={props.busy}
                      onClick={() => props.onEditKey(provider)}
                    >
                      <KeyRound />
                    </Button>
                  }
                />
                <TooltipContent>API key</TooltipContent>
              </Tooltip>
              <ConfirmDialog
                tooltip="Remove provider"
                trigger={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Remove ${provider.id}`}
                    disabled={props.busy}
                    className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  >
                    <Trash2 />
                  </Button>
                }
                title={`Remove ${provider.id}?`}
                detail="Its stored API key and discovered models will be removed."
                confirmLabel="Remove"
                onConfirm={() => props.onRemove(provider.id)}
              />
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}

interface ProviderDraft {
  id: string
  api: ProviderApi
  baseUrl: string
  apiKey?: string
  models?: ReadonlyArray<string>
}

export interface AddProviderDialogProps {
  readonly open: boolean
  readonly saving: boolean
  readonly error: string | null
  readonly onClose: () => void
  readonly onSubmit: (draft: ProviderDraft) => void
}

export function AddProviderDialog(props: AddProviderDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={open => (!open ? props.onClose() : undefined)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add provider</DialogTitle>
        </DialogHeader>
        <ProviderForm {...props} />
      </DialogContent>
    </Dialog>
  )
}

export interface ProviderFormProps extends Omit<AddProviderDialogProps, 'open' | 'onClose'> {
  readonly onClose?: () => void
}

export function ProviderForm(props: ProviderFormProps) {
  const [id, setId] = useState('')
  const [api, setApi] = useState<ProviderApi>('responses')
  const [baseUrl, setBaseUrl] = useState('https://api.openai.com/v1')
  const [apiKey, setApiKey] = useState('')
  const [modelsText, setModelsText] = useState('')

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    const models = modelsText
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
    const key = apiKey.trim()
    const draft: ProviderDraft = {
      id: id.trim(),
      api,
      baseUrl: baseUrl.trim(),
    }
    if (key) draft.apiKey = key
    if (models.length > 0) draft.models = models
    props.onSubmit(draft)
  }

  return (
    <form className="space-y-1" onSubmit={handleSubmit}>
      <FieldRow id="prov-id" label="Provider ID">
        <Input
          id="prov-id"
          className="font-mono"
          placeholder="openai"
          value={id}
          disabled={props.saving}
          onChange={e => setId(e.target.value)}
        />
      </FieldRow>
      <FieldRow labelId="prov-api-label" label="API">
        <Select
          items={apiItems}
          value={api}
          disabled={props.saving}
          onValueChange={v => {
            if (v && isProviderApi(v)) setApi(v)
          }}
        >
          <SelectTrigger aria-labelledby="prov-api-label">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {API_OPTIONS.map(option => (
              <SelectItem key={option} value={option}>
                {API_LABELS[option]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FieldRow>
      <FieldRow id="prov-url" label="Base URL">
        <Input
          id="prov-url"
          className="font-mono"
          placeholder="https://api.openai.com/v1"
          value={baseUrl}
          disabled={props.saving}
          onChange={e => setBaseUrl(e.target.value)}
        />
      </FieldRow>
      <FieldRow id="prov-key" label="API key">
        <Input
          id="prov-key"
          type="password"
          placeholder="Optional"
          value={apiKey}
          disabled={props.saving}
          onChange={e => setApiKey(e.target.value)}
        />
      </FieldRow>
      <FieldRow id="prov-models" label="Models">
        <Input
          id="prov-models"
          className="font-mono"
          placeholder="Optional comma-separated model IDs"
          value={modelsText}
          disabled={props.saving}
          onChange={e => setModelsText(e.target.value)}
        />
      </FieldRow>
      {props.error ? <FieldError>{props.error}</FieldError> : null}
      <div className="mt-5 flex justify-end gap-2">
        {props.onClose && (
          <Button type="button" variant="ghost" disabled={props.saving} onClick={props.onClose}>
            Cancel
          </Button>
        )}
        <Button type="submit" disabled={props.saving || !id.trim() || !baseUrl.trim()}>
          {props.saving ? 'Connecting…' : 'Connect provider'}
        </Button>
      </div>
    </form>
  )
}

export interface EditProviderKeyDialogProps {
  readonly provider: ProviderItem | null
  readonly saving: boolean
  readonly error: string | null
  readonly onClose: () => void
  readonly onSubmit: (apiKey: string) => void
}

export function EditProviderKeyDialog(props: EditProviderKeyDialogProps) {
  const [apiKey, setApiKey] = useState('')

  const save = (event: FormEvent) => {
    event.preventDefault()
    if (!props.provider) return
    props.onSubmit(apiKey.trim())
  }

  return (
    <Dialog
      open={props.provider !== null}
      onOpenChange={open => (!open ? props.onClose() : undefined)}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>API key · {props.provider?.id}</DialogTitle>
        </DialogHeader>
        <form className="space-y-1" onSubmit={save}>
          <FieldRow id="edit-prov-key" label="Key">
            <Input
              id="edit-prov-key"
              type="password"
              placeholder="Leave blank to clear"
              value={apiKey}
              disabled={props.saving}
              onChange={e => setApiKey(e.target.value)}
            />
          </FieldRow>
          {props.error ? <FieldError>{props.error}</FieldError> : null}
          <DialogFooter className="mt-4">
            <Button type="button" variant="ghost" disabled={props.saving} onClick={props.onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={props.saving}>
              {props.saving ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
