import { useAtomSet } from '@effect/atom-react'
import { useNavigate } from '@tanstack/react-router'
import { AtomMachine } from '@typeonce/effect-machine/reactivity'
import { useMachineResult } from '@typeonce/effect-machine-react'
import { AsyncResult } from 'effect/reactivity'
import { type FormEvent, useEffect, useState } from 'react'

import { FieldError, FieldRow } from '~/components/layout/Page.tsx'
import { Button } from '~/components/ui/button.tsx'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '~/components/ui/dialog.tsx'
import { Input } from '~/components/ui/input.tsx'

import { AgentsEvents } from './agentsMachine.ts'
import { AgentsOwner, useAgentsRoot } from './agentsContext.tsx'

const slugify = (raw: string) =>
  raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)

function CreateAgentForm(props: { readonly onClose: () => void }) {
  const machine = AgentsOwner.useMachine()
  const send = useAtomSet(machine.send)
  const root = useAgentsRoot()
  const navigate = useNavigate()
  const isCreating = AsyncResult.getOrElse(
    useMachineResult(AtomMachine.matches(machine, 'Action.Working')),
    () => false,
  )

  const [name, setName] = useState('')
  const [id, setId] = useState('')
  const [idTouched, setIdTouched] = useState(false)
  const lastCreatedId = root?.lastCreatedId ?? null
  const createError = root?.createError ?? null
  const { onClose } = props

  useEffect(() => {
    if (lastCreatedId === null) return
    onClose()
    send(AgentsEvents.ClearCreateState())
    void navigate({ to: '/agents/$agentId', params: { agentId: lastCreatedId } })
  }, [lastCreatedId, navigate, onClose, send])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const cleanId = id.trim()
    const cleanName = name.trim()
    if (cleanId === '' || cleanName === '') return
    send(AgentsEvents.Create({ id: cleanId, name: cleanName }))
  }

  return (
    <form onSubmit={submit} className="space-y-2">
      <FieldRow id="new-agent-name" label="Name">
        <Input
          id="new-agent-name"
          placeholder="Sunday"
          value={name}
          onChange={event => {
            const next = event.target.value
            setName(next)
            if (!idTouched) setId(slugify(next))
          }}
        />
      </FieldRow>
      <FieldRow id="new-agent-id" label="ID">
        <Input
          id="new-agent-id"
          placeholder="sunday"
          value={id}
          onChange={event => {
            setIdTouched(true)
            setId(event.target.value.toLowerCase())
          }}
          className="font-mono text-sm"
        />
      </FieldRow>
      {createError === null ? null : <FieldError>{createError}</FieldError>}
      <DialogFooter className="pt-2">
        <Button type="button" variant="ghost" onClick={props.onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={isCreating || name.trim() === '' || id.trim() === ''}>
          {isCreating ? 'Creating…' : 'Create'}
        </Button>
      </DialogFooter>
    </form>
  )
}

interface CreateAgentDialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
}

export function CreateAgentDialog(props: CreateAgentDialogProps) {
  const machine = AgentsOwner.useMachine()
  const send = useAtomSet(machine.send)

  const handleOpenChange = (next: boolean) => {
    props.onOpenChange(next)
    if (!next) send(AgentsEvents.ClearCreateState())
  }

  return (
    <Dialog open={props.open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New agent</DialogTitle>
        </DialogHeader>
        {props.open ? <CreateAgentForm onClose={() => handleOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  )
}
