import { RegistryContext } from '@effect/atom-react'
import { createRouter, RouterProvider } from '@tanstack/react-router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { Toaster } from './components/ui/sonner'
import { TooltipProvider } from './components/ui/tooltip'
import { registry } from './lib/registry'
import { routeTree } from './routeTree.gen'
import './styles.css'

const router = createRouter({ routeTree, defaultPreload: 'intent' })
void router.loadRouteChunk(router.routesById['/_app'])?.catch(() => undefined)
void router.loadRouteChunk(router.routesById['/_app/'])?.catch(() => undefined)

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}

const container = document.getElementById('root')
if (container !== null) {
  createRoot(container).render(
    <StrictMode>
      <RegistryContext.Provider value={registry}>
        <TooltipProvider delay={300}>
          <RouterProvider router={router} />
          <Toaster />
        </TooltipProvider>
      </RegistryContext.Provider>
    </StrictMode>,
  )
}
