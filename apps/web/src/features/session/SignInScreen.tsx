import { Session } from '@blob-1/client/session'
import type { AuthState } from '@blob-1/contracts'
import { useNavigate } from '@tanstack/react-router'
import { Effect } from 'effect'
import { Copy, KeyRound, Lock, RefreshCw } from 'lucide-react'
import { type FormEvent, useEffect, useState } from 'react'
import { toast } from 'sonner'

import { BlobTile } from '~/components/BlobMark'
import { FieldError } from '~/components/layout/Page'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Label } from '~/components/ui/label'
import { sessionLayer } from '~/lib/runtime'
import { fetchAuthState, markSignedIn } from '~/lib/session'

function generateEncryptionKey(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

function headingFor(state: AuthState | 'loading' | 'unreachable'): string {
  if (state === 'setup') return 'Initialize Blob-1'
  if (state === 'locked') return 'Unlock Blob-1'
  return 'Sign in to Blob-1'
}

export function SignInScreen() {
  const navigate = useNavigate()
  const [authState, setAuthState] = useState<AuthState | 'loading' | 'unreachable'>('loading')

  const enterApp = () => {
    markSignedIn()
    void navigate({ to: '/', replace: true })
  }

  useEffect(() => {
    void fetchAuthState().then(state => {
      if (state === 'authenticated') {
        markSignedIn()
        void navigate({ to: '/', replace: true })
        return
      }
      setAuthState(state)
    })
  }, [navigate])

  return (
    <div className="auth-page grid min-h-dvh place-items-center px-4 pt-[max(4rem,env(safe-area-inset-top))] pb-[max(4rem,env(safe-area-inset-bottom))]">
      <div className="flex w-full max-w-[360px] flex-col gap-5 rounded-[14px] border border-border bg-card p-6 shadow-[var(--shadow-dialog)] md:rounded-[12px]">
        <div className="flex flex-col items-center gap-2.5">
          <BlobTile className="size-9 rounded-[9px] md:size-8 md:rounded-[8px]" />
          <h1 className="text-[22px] font-semibold tracking-[-0.015em] text-foreground md:text-[18px] md:font-medium md:tracking-[-0.01em]">
            {headingFor(authState)}
          </h1>
        </div>

        {authState === 'loading' ? (
          <p className="text-center text-[13px] text-muted-foreground">Checking server…</p>
        ) : authState === 'unreachable' ? (
          <div className="flex flex-col gap-3">
            <FieldError>Cannot reach server.</FieldError>
            <Button
              type="button"
              onClick={() => {
                setAuthState('loading')
                void fetchAuthState().then(setAuthState)
              }}
            >
              Retry
            </Button>
          </div>
        ) : authState === 'setup' ? (
          <SetupForm onDone={enterApp} />
        ) : authState === 'locked' ? (
          <UnlockForm
            onUnlocked={nextState => {
              if (nextState === 'authenticated') {
                enterApp()
              } else {
                setAuthState('unauthenticated')
              }
            }}
          />
        ) : (
          <LoginForm onDone={enterApp} />
        )}
      </div>
    </div>
  )
}

interface DoneProps {
  readonly onDone: () => void
}

function SetupForm(props: DoneProps) {
  const [appKey, setAppKey] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    if (password !== confirmPassword) {
      setError('Passwords do not match.')
      return
    }
    setSubmitting(true)
    const outcome = await Effect.runPromise(
      Effect.flatMap(Session, s => s.setup(password, appKey)).pipe(
        Effect.map((): string | null => null),
        Effect.catch(err =>
          Effect.succeed<string | null>(err._tag === 'AuthFailure' ? err.message : 'Setup failed.'),
        ),
        Effect.provide(sessionLayer),
      ),
    )
    setSubmitting(false)
    if (outcome !== null) {
      setError(outcome)
      return
    }
    props.onDone()
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={e => void handleSubmit(e)}>
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <Label htmlFor="setup-key">Encryption key</Label>
          <div className="flex gap-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setAppKey(generateEncryptionKey())}
            >
              <RefreshCw className="mr-1 size-3.5" />
              Generate
            </Button>
            {appKey ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  void navigator.clipboard.writeText(appKey)
                  toast.success('Encryption key copied')
                }}
              >
                <Copy className="mr-1 size-3.5" />
                Copy
              </Button>
            ) : null}
          </div>
        </div>
        <Input
          id="setup-key"
          type="text"
          autoComplete="off"
          placeholder="Save this in your password manager"
          value={appKey}
          onChange={e => setAppKey(e.target.value)}
          readOnly={submitting}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="setup-password">Dashboard password</Label>
        <Input
          id="setup-password"
          type="password"
          autoComplete="new-password"
          placeholder="Password"
          value={password}
          onChange={e => setPassword(e.target.value)}
          readOnly={submitting}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="setup-confirm">Confirm password</Label>
        <Input
          id="setup-confirm"
          type="password"
          autoComplete="new-password"
          placeholder="Confirm password"
          value={confirmPassword}
          onChange={e => setConfirmPassword(e.target.value)}
          readOnly={submitting}
        />
      </div>

      {error ? <FieldError>{error}</FieldError> : null}

      <Button type="submit" disabled={submitting || !appKey || !password}>
        <KeyRound className="mr-1.5 size-4" />
        {submitting ? 'Initializing…' : 'Initialize & Unlock'}
      </Button>
    </form>
  )
}

interface UnlockFormProps {
  readonly onUnlocked: (nextState: AuthState) => void
}

function UnlockForm(props: UnlockFormProps) {
  const [appKey, setAppKey] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    setSubmitting(true)
    const outcome = await Effect.runPromise(
      Effect.flatMap(Session, s => s.unlock(appKey)).pipe(
        Effect.map(nextState => ({ ok: true as const, nextState })),
        Effect.catch(err =>
          Effect.succeed({
            ok: false as const,
            message: err._tag === 'AuthFailure' ? err.message : 'Failed to unlock server.',
          }),
        ),
        Effect.provide(sessionLayer),
      ),
    )
    setSubmitting(false)
    if (!outcome.ok) {
      setError(outcome.message)
      return
    }
    props.onUnlocked(outcome.nextState)
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={e => void handleSubmit(e)}>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="unlock-key">Encryption key</Label>
        <Input
          id="unlock-key"
          type="password"
          autoComplete="off"
          placeholder="Enter encryption key"
          value={appKey}
          onChange={e => setAppKey(e.target.value)}
          readOnly={submitting}
        />
      </div>
      {error ? <FieldError>{error}</FieldError> : null}
      <Button type="submit" disabled={submitting || !appKey}>
        <Lock className="mr-1.5 size-4" />
        {submitting ? 'Unlocking…' : 'Unlock'}
      </Button>
    </form>
  )
}

function LoginForm(props: DoneProps) {
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    setSubmitting(true)
    const outcome = await Effect.runPromise(
      Effect.flatMap(Session, s => s.signIn(password)).pipe(
        Effect.map((): string | null => null),
        Effect.catch(err =>
          Effect.succeed<string | null>(
            err._tag === 'AuthFailure' ? err.message : 'Sign in failed.',
          ),
        ),
        Effect.provide(sessionLayer),
      ),
    )
    setSubmitting(false)
    if (outcome !== null) {
      setError(outcome)
      return
    }
    props.onDone()
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={e => void handleSubmit(e)}>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="signin-password" className="sr-only">
          Password
        </Label>
        <Input
          id="signin-password"
          type="password"
          autoComplete="current-password"
          placeholder="Password"
          value={password}
          onChange={e => setPassword(e.target.value)}
          readOnly={submitting}
        />
      </div>
      {error ? <FieldError>{error}</FieldError> : null}
      <Button type="submit" disabled={submitting || !password}>
        {submitting ? 'Signing in…' : 'Sign in'}
      </Button>
    </form>
  )
}
