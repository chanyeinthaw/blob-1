import type { ModelCatalog } from '@blob-1/contracts'
import { useAtomSet } from '@effect/atom-react'
import { useCallback, useEffect } from 'react'

import { MachineAtoms } from '~/lib/runtime.ts'
import { createPersistentMachineContext } from '~/lib/shellMachines.tsx'
import { useChangeRefresh } from '~/lib/useBackgroundRefresh.ts'

import { CatalogEvents, CatalogMachine } from './catalogMachine.ts'

export const CatalogOwner = createPersistentMachineContext(
  'settings-catalog',
  ({ input }: { readonly input: ModelCatalog }) => MachineAtoms.make(CatalogMachine, input),
)

export function useCatalog() {
  const machine = CatalogOwner.useMachine()
  const send = useAtomSet(machine.send)
  const refresh = useCallback(() => send(CatalogEvents.Refresh()), [send])
  useEffect(() => refresh(), [refresh])
  useChangeRefresh('models', refresh)
  return { machine, send }
}
