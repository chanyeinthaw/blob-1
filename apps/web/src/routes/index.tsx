import { useAtomValue } from '@effect/atom-react'
import { createFileRoute, Navigate } from '@tanstack/react-router'
import { AsyncResult } from 'effect/reactivity'

import { EmptyLine, panelClassName } from '~/components/layout/Page.tsx'
import { agentsListAtom } from '~/features/shell/agentsState.ts'
import { cn } from '~/lib/utils.ts'

export const Route = createFileRoute('/')({ component: IndexPage })

function IndexPage() {
  const result = useAtomValue(agentsListAtom)
  const first = AsyncResult.getOrElse(result, () => [])[0]
  if (first !== undefined)
    return <Navigate to="/agents/$agentId" params={{ agentId: first.id }} replace />
  return (
    <div className={cn(panelClassName, 'flex-col p-8')}>
      <EmptyLine>{AsyncResult.isFailure(result) ? 'Could not load agents.' : 'Loading…'}</EmptyLine>
    </div>
  )
}
