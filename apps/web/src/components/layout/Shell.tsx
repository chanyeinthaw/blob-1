import { useAtomSet, useAtomValue } from '@effect/atom-react'
import { Navigate, useNavigate } from '@tanstack/react-router'
import { AsyncResult } from 'effect/reactivity'
import { LogOut } from 'lucide-react'
import { type ReactNode, useEffect } from 'react'
import { toast } from 'sonner'
import { ConfirmDialog } from '~/components/ConfirmDialog'
import { Button } from '~/components/ui/button'
import { signOutAtom, unauthorizedAtom } from '~/features/session/connection'
import { clearSignedIn } from '~/lib/session'
import { ShellMachinesProvider } from '~/lib/shellMachines'

function useSignOut() {
  const signOut = useAtomSet(signOutAtom, { mode: 'promise' })
  const navigate = useNavigate()
  return () => {
    signOut().then(
      () => {
        clearSignedIn()
        return navigate({ to: '/login', replace: true })
      },
      () => toast.error('Sign out failed. Try again.'),
    )
  }
}

function UnauthorizedRedirect() {
  const result = useAtomValue(unauthorizedAtom)
  const unauthorized = AsyncResult.getOrElse(result, () => false)
  useEffect(() => {
    if (unauthorized) clearSignedIn()
  }, [unauthorized])
  return unauthorized ? <Navigate to="/login" replace /> : null
}

interface ShellProps {
  readonly children: ReactNode
}

export function SignOut() {
  const signOut = useSignOut()
  return (
    <ConfirmDialog
      title="Sign out?"
      confirmLabel="Sign out"
      confirmVariant="default"
      tooltip="Sign out"
      tooltipSide="right"
      tooltipSideOffset={12}
      onConfirm={signOut}
      trigger={
        <Button
          variant="ghost"
          size="icon"
          aria-label="Sign out"
          className="size-8 rounded-[8px] text-muted-foreground hover:bg-accent hover:text-foreground md:size-8"
        >
          <LogOut className="size-3.5" strokeWidth={1.75} />
        </Button>
      }
    />
  )
}

export function SignOutRow() {
  const signOut = useSignOut()
  return (
    <ConfirmDialog
      title="Sign out?"
      confirmLabel="Sign out"
      confirmVariant="default"
      onConfirm={signOut}
      trigger={
        <Button
          variant="ghost"
          className="h-10 w-full justify-start gap-2.5 rounded-[8px] px-2.5 text-[13px] font-medium text-muted-foreground md:hidden"
        >
          <LogOut className="size-3.5 shrink-0" strokeWidth={1.75} />
          Sign out
        </Button>
      }
    />
  )
}
export function Shell(props: ShellProps) {
  useEffect(() => {
    const root = document.documentElement
    const viewport = window.visualViewport
    const updateViewport = () => {
      root.style.setProperty(
        '--visual-viewport-height',
        `${viewport?.height ?? window.innerHeight}px`,
      )
      root.style.setProperty('--visual-viewport-offset-top', `${viewport?.offsetTop ?? 0}px`)
    }
    updateViewport()
    window.addEventListener('resize', updateViewport)
    viewport?.addEventListener('resize', updateViewport)
    viewport?.addEventListener('scroll', updateViewport)
    return () => {
      window.removeEventListener('resize', updateViewport)
      viewport?.removeEventListener('resize', updateViewport)
      viewport?.removeEventListener('scroll', updateViewport)
      root.style.removeProperty('--visual-viewport-height')
      root.style.removeProperty('--visual-viewport-offset-top')
    }
  }, [])

  return (
    <ShellMachinesProvider>
      <div className="app-shell flex">
        {props.children}
        <UnauthorizedRedirect />
      </div>
    </ShellMachinesProvider>
  )
}
