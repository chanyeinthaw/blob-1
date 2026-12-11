import { createFileRoute } from '@tanstack/react-router'

import { panelClassName } from '~/components/layout/Page.tsx'
import { ProvidersPage } from '~/features/settings/ProvidersPage.tsx'
import { cn } from '~/lib/utils.ts'

export const Route = createFileRoute('/providers')({ component: ProvidersRoute })

function ProvidersRoute() {
  return (
    <div className={cn(panelClassName, 'flex-row')}>
      <ProvidersPage />
    </div>
  )
}
