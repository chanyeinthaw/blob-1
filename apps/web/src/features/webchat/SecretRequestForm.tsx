import type { ChatSurface } from '@blob-1/contracts'
import { KeyRound } from 'lucide-react'
import { type FormEvent, useEffect, useState } from 'react'

import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'

type Status = 'checking' | 'open' | 'saving' | 'saved' | 'closed' | 'failed'

interface SecretRequestFormProps {
  readonly ui: Extract<ChatSurface, { component: 'SecretRequest' }>
}

export function SecretRequestForm({ ui }: SecretRequestFormProps) {
  const [status, setStatus] = useState<Status>('checking')
  const [value, setValue] = useState('')
  const url = '/secret/' + ui.request

  useEffect(() => {
    const controller = new AbortController()
    fetch(url, { signal: controller.signal })
      .then(response => setStatus(response.ok ? 'open' : 'closed'))
      .catch(() => {
        if (!controller.signal.aborted) setStatus('failed')
      })
    return () => controller.abort()
  }, [url])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setStatus('saving')
    fetch(url, { method: 'POST', body: new URLSearchParams({ value }) })
      .then(response => {
        setValue('')
        setStatus(response.ok ? 'saved' : 'closed')
      })
      .catch(() => setStatus('failed'))
  }

  const editable = status === 'open' || status === 'saving' || status === 'failed'
  return (
    <form onSubmit={submit} className="flex min-w-[min(280px,60vw)] flex-col gap-2">
      <div className="flex items-center gap-2 font-semibold">
        <KeyRound className="size-4 shrink-0" />
        <span className="flex-1">{ui.label || ui.name}</span>
      </div>
      {editable ? (
        <div className="flex gap-2">
          <Input
            type="password"
            autoComplete="off"
            aria-label={ui.label || ui.name}
            value={value}
            disabled={status === 'saving'}
            onChange={e => setValue(e.target.value)}
          />
          <Button type="submit" disabled={status === 'saving' || !value}>
            {status === 'saving' ? 'Saving…' : 'Save'}
          </Button>
        </div>
      ) : (
        <span className="text-muted-foreground">
          {status === 'checking' ? 'Loading…' : status === 'saved' ? 'Saved' : 'Expired or used'}
        </span>
      )}
      {status === 'failed' ? <span className="text-destructive">Could not save</span> : null}
    </form>
  )
}
