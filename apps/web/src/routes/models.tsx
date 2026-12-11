import { createFileRoute } from '@tanstack/react-router'

import { panelClassName } from '~/components/layout/Page.tsx'
import { ModelsPage } from '~/features/settings/ModelsPage.tsx'
import { cn } from '~/lib/utils.ts'

export const Route = createFileRoute('/models')({ component: ModelsRoute })

function ModelsRoute() {
  return (
    <div className={cn(panelClassName, 'flex-row')}>
      <ModelsPage />
    </div>
  )
}
