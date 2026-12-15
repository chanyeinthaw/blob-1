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
          className="size-10 rounded-xl text-muted-foreground md:size-10"
        >
          <LogOut />
        </Button>
      }
    />
  )
}
export function Shell(props: ShellProps) {
  return (
    <ShellMachinesProvider>
      <div className="flex h-dvh">
        {props.children}
        <UnauthorizedRedirect />
      </div>
    </ShellMachinesProvider>
  )
}
