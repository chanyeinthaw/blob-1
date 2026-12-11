import { useAtomSet } from '@effect/atom-react'
import { AtomMachine } from '@typeonce/effect-machine/reactivity'
import { useMachineResult } from '@typeonce/effect-machine-react'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { useCallback, useEffect } from 'react'

import { MachineAtoms } from '~/lib/runtime.ts'
import { createPersistentMachineContext } from '~/lib/shellMachines.tsx'
import { useChangeRefresh } from '~/lib/useBackgroundRefresh.ts'

import { AgentsEvents, type AgentsInput, AgentsMachine } from './agentsMachine.ts'

export const AgentsOwner = createPersistentMachineContext(
  'agents',
  ({ input }: { readonly input: AgentsInput }) => MachineAtoms.make(AgentsMachine, input),
)

export function useAgentsRoot() {
  const machine = AgentsOwner.useMachine()
  const result = useMachineResult(AtomMachine.select(machine, ''))
  return AsyncResult.match(result, {
    onInitial: () => undefined,
    onFailure: () => undefined,
    onSuccess: ({ value }) => Option.getOrUndefined(value),
  })
}

export function AgentsRefresher() {
  const machine = AgentsOwner.useMachine()
  const send = useAtomSet(machine.send)
  useEffect(() => {
    send(AgentsEvents.Refresh())
  }, [send])
  const refresh = useCallback(() => send(AgentsEvents.Refresh()), [send])
  useChangeRefresh('agents', refresh)
  return null
}
