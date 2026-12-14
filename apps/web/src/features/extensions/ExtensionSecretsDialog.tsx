import type { ExtensionItem } from '@blob-1/contracts'
import { useAtomRefresh, useAtomValue } from '@effect/atom-react'
import { KeyRound, Plus } from 'lucide-react'
import { useState } from 'react'

import { FieldError, pageErrorMessage } from '~/components/layout/Page'
import { Button } from '~/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '~/components/ui/dialog'
import { Input } from '~/components/ui/input'
import { Switch } from '~/components/ui/switch'
import { SECRET_NAME, secretsPageAtom } from '~/features/secrets/secretsState'
import { useBackgroundRefresh, useChangeRefresh } from '~/lib/useBackgroundRefresh'

interface ExtensionSecretsDialogProps {
  readonly extension: ExtensionItem
  readonly saving: boolean
  readonly error: string | null
  readonly onClose: () => void
  readonly onSubmit: (secrets: ReadonlyArray<string>) => void
}

export function ExtensionSecretsDialog({
  extension,
  saving,
  error,
  onClose,
  onSubmit,
}: ExtensionSecretsDialogProps) {
  const result = useAtomValue(secretsPageAtom)
  const refresh = useAtomRefresh(secretsPageAtom)
  useBackgroundRefresh(refresh, result._tag !== 'Initial')
  useChangeRefresh('secrets', refresh)

  const [allowed, setAllowed] = useState(extension.allowedSecrets)
  const [draft, setDraft] = useState('')
  const names = draft
    .split(',')
    .map(name => name.trim())
    .filter(Boolean)
  const invalid = names.some(name => !SECRET_NAME.test(name))
  const stored = result._tag === 'Success' ? result.value.secrets.map(secret => secret.name) : []
  const options = new Set([
    ...extension.allowedSecrets,
    ...extension.unauthorizedSecrets,
    ...stored,
    ...allowed,
  ])
  const changed =
    allowed.length !== extension.allowedSecrets.length ||
    allowed.some(name => !extension.allowedSecrets.includes(name))

  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="gap-5 rounded-[22px] p-5 sm:max-w-[400px]">
        <DialogHeader className="flex-row items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-secondary">
            <KeyRound aria-hidden="true" className="size-5" />
          </span>
          <div className="min-w-0">
            <DialogTitle>Secret access</DialogTitle>
            <DialogDescription className="mt-0.5 font-mono text-xs wrap-anywhere">
              {extension.id}
            </DialogDescription>
          </div>
        </DialogHeader>
        <div className="grid min-w-0 gap-3">
          {options.size > 0 && (
            <div className="max-h-[40dvh] divide-y overflow-y-auto overscroll-contain rounded-xl border">
              {Array.from(options, name => (
                <label
                  key={name}
                  className="flex min-h-11 items-center gap-3 px-3 py-2 hover:bg-muted/60"
                >
                  <span className="flex-1 font-mono text-[13px] wrap-anywhere">{name}</span>
                  {result._tag === 'Success' && !stored.includes(name) && (
                    <span className="text-xs text-muted-foreground">Not stored</span>
                  )}
                  <Switch
                    aria-label={name}
                    checked={allowed.includes(name)}
                    disabled={saving}
                    onCheckedChange={checked =>
                      setAllowed(
                        checked ? [...allowed, name] : allowed.filter(item => item !== name),
                      )
                    }
                  />
                </label>
              ))}
            </div>
          )}
          {result._tag === 'Failure' && <FieldError>{pageErrorMessage(result.cause)}</FieldError>}
          <form
            className="flex gap-2"
            onSubmit={event => {
              event.preventDefault()
              if (invalid || !names.length || saving) return
              setAllowed([...new Set([...allowed, ...names])])
              setDraft('')
            }}
          >
            <Input
              aria-label="Secret name"
              placeholder="Secret name"
              className="h-10 rounded-xl px-3 md:h-10"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={draft}
              disabled={saving}
              aria-invalid={invalid}
              onChange={event => setDraft(event.target.value)}
            />
            <Button
              type="submit"
              variant="secondary"
              className="h-10 rounded-xl px-3 md:h-10"
              disabled={saving || !names.length || invalid}
            >
              <Plus /> Add
            </Button>
          </form>
          {invalid && <FieldError>Invalid secret name</FieldError>}
          {error && <FieldError>{error}</FieldError>}
        </div>
        <DialogFooter className="m-0 flex-row justify-end border-0 bg-transparent p-0">
          <Button variant="ghost" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button
            className="min-w-20"
            disabled={saving || !changed || !!draft.trim()}
            onClick={() => onSubmit(allowed)}
          >
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
