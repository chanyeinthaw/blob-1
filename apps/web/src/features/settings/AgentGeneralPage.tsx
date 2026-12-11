import { useAtomSet } from '@effect/atom-react'
import { AtomMachine } from '@typeonce/effect-machine/reactivity'
import { useMachineResult } from '@typeonce/effect-machine-react'
import { AsyncResult } from 'effect/reactivity'
import { type FormEvent, useState } from 'react'

import { EmptyLine, FieldRow, Section } from '~/components/layout/Page.tsx'
import { SplitDetail } from '~/components/layout/SplitPage.tsx'
import { Button } from '~/components/ui/button.tsx'
import { Input } from '~/components/ui/input.tsx'
import { AgentsEvents } from '~/features/shell/agentsMachine.ts'
import { AgentsOwner, useAgentsRoot } from '~/features/shell/agentsContext.tsx'

export function AgentGeneralPage(props: {
  readonly agentId: string
  readonly isListView: boolean
}) {
  const agent = useAgentsRoot()?.agents.find(entry => entry.id === props.agentId)
  const agentName = agent?.name ?? props.agentId

  return (
    <SplitDetail
      title="General"
      isListView={props.isListView}
      backTo="/settings/agents/$agentId"
      backParams={{ agentId: props.agentId }}
      backLabel={agentName}
    >
      {agent === undefined ? (
        <EmptyLine>Loading…</EmptyLine>
      ) : (
        <AgentGeneralForm
          key={`${agent.id}:${agent.name}`}
          agentId={agent.id}
          initialName={agent.name}
        />
      )}
    </SplitDetail>
  )
}

function AgentGeneralForm(props: { readonly agentId: string; readonly initialName: string }) {
  const machine = AgentsOwner.useMachine()
  const send = useAtomSet(machine.send)
  const busy = AsyncResult.getOrElse(
    useMachineResult(AtomMachine.matches(machine, 'Action.Working')),
    () => false,
  )
  const [name, setName] = useState(props.initialName)
  const dirty = name.trim() !== '' && name.trim() !== props.initialName

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (dirty && !busy) send(AgentsEvents.Rename({ id: props.agentId, name: name.trim() }))
  }

  return (
    <Section title="Agent">
      <div className="space-y-3 rounded-2xl border border-border bg-card px-4 py-3.5 shadow-xs">
        <form onSubmit={submit}>
          <FieldRow id={`agent-name-${props.agentId}`} label="Name">
            <div className="flex items-center justify-end gap-2">
              <Input
                id={`agent-name-${props.agentId}`}
                value={name}
                onChange={event => setName(event.target.value)}
                disabled={busy}
                className="max-w-xs"
              />
              {dirty ? (
                <Button type="submit" size="sm" disabled={busy}>
                  Save
                </Button>
              ) : null}
            </div>
          </FieldRow>
        </form>
        <FieldRow labelId={`agent-id-${props.agentId}`} label="ID">
          <output
            aria-labelledby={`agent-id-${props.agentId}`}
            className="block pt-1.5 font-mono text-sm break-words text-muted-foreground [overflow-wrap:anywhere]"
          >
            {props.agentId}
          </output>
        </FieldRow>
      </div>
    </Section>
  )
}
