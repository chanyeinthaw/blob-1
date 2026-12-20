import { Api } from '@blob-1/client/api'
import { getDesktopBridge } from '@blob-1/client/serverUrl'
import { Session } from '@blob-1/client/session'
import { AuthState } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { BlobTile } from '~/components/BlobMark'
import { CopyIcon, KeyRoundIcon, LockIcon, RefreshCwIcon } from '~/components/icons'
import { FieldError } from '~/components/layout/Page'
import { buttonClass, inputClass, labelClass } from '~/components/ui/styles'
import { checkAuthState, markSignedIn } from '~/lib/session'

const SignInViewState = Schema.Union([AuthState, Schema.Literals(['loading', 'unreachable'])])
type SignInViewState = typeof SignInViewState.Type

export const SignInEvents = UiSchema.TaggedEnum({
  Authenticated: {},
  RequestedSwitchServer: {},
})

function generateEncryptionKey(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

function headingFor(state: SignInViewState): string {
  if (state === 'setup') return 'Initialize Blob-1'
  if (state === 'locked') return 'Unlock Blob-1'
  return 'Sign in to Blob-1'
}

const SignInMessage = UiSchema.TaggedEnum({
  LoadedAuth: { state: SignInViewState },
  ClickedRetry: {},
  ClickedSwitchServer: {},
  UpdatedAppKey: { value: Schema.String },
  UpdatedPassword: { value: Schema.String },
  UpdatedConfirm: { value: Schema.String },
  ClickedGenerateKey: {},
  ClickedCopyKey: {},
  SubmittedSetup: {},
  SubmittedUnlock: {},
  SubmittedLogin: {},
  SucceededAuth: { nextState: Schema.optional(AuthState) },
  FailedAuth: { error: Schema.String },
})

export class LoadAuthState extends Command.Service<LoadAuthState>()('session/LoadAuthState', {
  success: SignInMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const session = yield* Session
      return () =>
        checkAuthState.pipe(
          Effect.provideService(Session, session),
          Effect.tap(state => (state === 'authenticated' ? api.reconnect : Effect.void)),
          Effect.map(state => SignInMessage.LoadedAuth({ state })),
        )
    }),
  )
}

export class SubmitSetup extends Command.Service<SubmitSetup>()('session/SubmitSetup', {
  args: { password: Schema.String, appKey: Schema.String },
  success: SignInMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const session = yield* Session
      return ({ password, appKey }) =>
        session.setup(password, appKey).pipe(
          Effect.tap(() => api.reconnect),
          Effect.match({
            onSuccess: () => SignInMessage.SucceededAuth({}),
            onFailure: err =>
              SignInMessage.FailedAuth({
                error: err._tag === 'AuthFailure' ? err.message : 'Setup failed.',
              }),
          }),
        )
    }),
  )
}

export class SubmitUnlock extends Command.Service<SubmitUnlock>()('session/SubmitUnlock', {
  args: { appKey: Schema.String },
  success: SignInMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const session = yield* Session
      return ({ appKey }) =>
        session.unlock(appKey).pipe(
          Effect.tap(nextState => (nextState === 'authenticated' ? api.reconnect : Effect.void)),
          Effect.match({
            onSuccess: nextState => SignInMessage.SucceededAuth({ nextState }),
            onFailure: err =>
              SignInMessage.FailedAuth({
                error: err._tag === 'AuthFailure' ? err.message : 'Failed to unlock server.',
              }),
          }),
        )
    }),
  )
}

export class SubmitLogin extends Command.Service<SubmitLogin>()('session/SubmitLogin', {
  args: { password: Schema.String },
  success: SignInMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const session = yield* Session
      return ({ password }) =>
        session.signIn(password).pipe(
          Effect.tap(() => api.reconnect),
          Effect.match({
            onSuccess: () => SignInMessage.SucceededAuth({}),
            onFailure: err =>
              SignInMessage.FailedAuth({
                error: err._tag === 'AuthFailure' ? err.message : 'Sign in failed.',
              }),
          }),
        )
    }),
  )
}

export class CopyEncryptionKey extends Command.Service<CopyEncryptionKey>()(
  'session/CopyEncryptionKey',
  { args: { value: Schema.String } },
) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ value }) =>
      Effect.tryPromise(() => navigator.clipboard.writeText(value)).pipe(Effect.ignore),
    ),
  )
}

export const SignInScreen = Html.component({
  name: 'SignInScreen',
  model: Schema.Struct({
    authState: SignInViewState,
    appKey: Schema.String,
    password: Schema.String,
    confirmPassword: Schema.String,
    submitting: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: SignInMessage,
  events: SignInEvents,
}).make({
  init: $ =>
    $.set({
      authState: 'loading',
      appKey: '',
      password: '',
      confirmPassword: '',
      submitting: false,
      error: null,
    }).run(LoadAuthState.make()),
  update: {
    LoadedAuth: ($, { state }) => {
      if (state === 'authenticated') {
        markSignedIn()
        return $.evolve({ authState: state }).emit(SignInEvents.Authenticated())
      }
      return $.evolve({ authState: state, error: null, submitting: false })
    },
    ClickedRetry: $ => $.evolve({ authState: 'loading', error: null }).run(LoadAuthState.make()),
    ClickedSwitchServer: $ => $.emit(SignInEvents.RequestedSwitchServer()),
    UpdatedAppKey: ($, { value }) => $.evolve({ appKey: value }),
    UpdatedPassword: ($, { value }) => $.evolve({ password: value }),
    UpdatedConfirm: ($, { value }) => $.evolve({ confirmPassword: value }),
    ClickedGenerateKey: $ => $.evolve({ appKey: generateEncryptionKey() }),
    ClickedCopyKey: $ => $.run(CopyEncryptionKey.make({ value: $.model.appKey })),
    SubmittedSetup: $ => {
      if ($.model.password !== $.model.confirmPassword) {
        return $.evolve({ error: 'Passwords do not match.' })
      }
      return $.evolve({ submitting: true, error: null }).run(
        SubmitSetup.make({ password: $.model.password, appKey: $.model.appKey }),
      )
    },
    SubmittedUnlock: $ =>
      $.evolve({ submitting: true, error: null }).run(
        SubmitUnlock.make({ appKey: $.model.appKey }),
      ),
    SubmittedLogin: $ =>
      $.evolve({ submitting: true, error: null }).run(
        SubmitLogin.make({ password: $.model.password }),
      ),
    SucceededAuth: ($, { nextState }) => {
      if (nextState !== undefined && nextState !== 'authenticated') {
        return $.evolve({
          authState: 'unauthenticated',
          submitting: false,
          error: null,
          appKey: '',
        })
      }
      markSignedIn()
      return $.evolve({ submitting: false, error: null }).emit(SignInEvents.Authenticated())
    },
    FailedAuth: ($, { error }) => $.evolve({ submitting: false, error }),
  },
  view: (h, model) =>
    h.div
      .class(
        'auth-page grid min-h-dvh w-full place-items-center px-4 pt-[max(4rem,env(safe-area-inset-top))] pb-[max(4rem,env(safe-area-inset-bottom))]',
      )
      .children(
        h.div
          .class(
            'flex w-full max-w-[360px] flex-col gap-5 rounded-[14px] border border-border bg-card p-6 shadow-[var(--shadow-dialog)] md:rounded-[12px]',
          )
          .children(
            h.div
              .class('flex flex-col items-center gap-2.5')
              .children(
                BlobTile(h, 'size-9 rounded-[9px] md:size-8 md:rounded-[8px]'),
                h.h1
                  .class(
                    'text-[22px] font-semibold tracking-[-0.015em] text-foreground md:text-[18px] md:font-medium md:tracking-[-0.01em]',
                  )
                  .children(headingFor(model.authState)),
              ),
            model.authState === 'loading'
              ? h.p
                  .class('text-center text-[13px] text-muted-foreground')
                  .children('Checking server…')
              : model.authState === 'unreachable'
                ? h.div
                    .class('flex flex-col gap-3')
                    .children(
                      FieldError(h, 'Cannot reach server.'),
                      h.button
                        .attrs({ type: 'button' })
                        .class(buttonClass())
                        .on('click', SignInMessage.ClickedRetry())
                        .children('Retry'),
                    )
                : model.authState === 'setup'
                  ? renderSetupForm(h, model)
                  : model.authState === 'locked'
                    ? renderUnlockForm(h, model)
                    : renderLoginForm(h, model),
            renderDesktopServerFooter(h),
          ),
      ),
})

function renderDesktopServerFooter(h: Html.H<typeof SignInMessage.Type>) {
  const desktop = getDesktopBridge()
  if (!desktop) return null
  const current = desktop.getServerUrlSync()
  return h.div
    .class('flex items-center justify-between gap-2 border-t border-border pt-3 text-[12px]')
    .children(
      h.span.class('truncate text-muted-foreground').children(current ?? ''),
      h.button
        .attrs({ type: 'button' })
        .class(
          'shrink-0 text-muted-foreground underline-offset-4 hover:text-foreground hover:underline',
        )
        .on('click', SignInMessage.ClickedSwitchServer())
        .children('Switch server'),
    )
}

function renderSetupForm(
  h: Html.H<typeof SignInMessage.Type>,
  model: {
    readonly appKey: string
    readonly password: string
    readonly confirmPassword: string
    readonly submitting: boolean
    readonly error: string | null
  },
) {
  return h.form
    .class('flex flex-col gap-4')
    .on('submit', SignInMessage.SubmittedSetup())
    .children(
      h.div.class('flex flex-col gap-1.5').children(
        h.div.class('flex items-center justify-between').children(
          h.label.attrs({ for: 'setup-key' }).class(labelClass()).children('Encryption key'),
          h.div.class('flex gap-1').children(
            h.button
              .attrs({ type: 'button' })
              .class(buttonClass({ variant: 'ghost', size: 'sm' }))
              .on('click', SignInMessage.ClickedGenerateKey())
              .children(RefreshCwIcon(h, { className: 'mr-1 size-3.5' }), 'Generate'),
            model.appKey
              ? h.button
                  .attrs({ type: 'button' })
                  .class(buttonClass({ variant: 'ghost', size: 'sm' }))
                  .on('click', SignInMessage.ClickedCopyKey())
                  .children(CopyIcon(h, { className: 'mr-1 size-3.5' }), 'Copy')
              : null,
          ),
        ),
        h.input
          .attrs({
            id: 'setup-key',
            type: 'text',
            autocomplete: 'off',
            placeholder: 'Save this in your password manager',
            readonly: model.submitting ? '' : undefined,
          })
          .value(model.appKey)
          .class(inputClass())
          .on('input', ({ value }) => SignInMessage.UpdatedAppKey({ value })),
      ),
      h.div.class('flex flex-col gap-1.5').children(
        h.label.attrs({ for: 'setup-password' }).class(labelClass()).children('Dashboard password'),
        h.input
          .attrs({
            id: 'setup-password',
            type: 'password',
            autocomplete: 'new-password',
            placeholder: 'Password',
            readonly: model.submitting ? '' : undefined,
          })
          .value(model.password)
          .class(inputClass())
          .on('input', ({ value }) => SignInMessage.UpdatedPassword({ value })),
      ),
      h.div.class('flex flex-col gap-1.5').children(
        h.label.attrs({ for: 'setup-confirm' }).class(labelClass()).children('Confirm password'),
        h.input
          .attrs({
            id: 'setup-confirm',
            type: 'password',
            autocomplete: 'new-password',
            placeholder: 'Confirm password',
            readonly: model.submitting ? '' : undefined,
          })
          .value(model.confirmPassword)
          .class(inputClass())
          .on('input', ({ value }) => SignInMessage.UpdatedConfirm({ value })),
      ),
      model.error ? FieldError(h, model.error) : null,
      h.button
        .attrs({ type: 'submit' })
        .disabled(model.submitting || !model.appKey || !model.password)
        .class(buttonClass())
        .children(
          KeyRoundIcon(h, { className: 'mr-1.5 size-4' }),
          model.submitting ? 'Initializing…' : 'Initialize & Unlock',
        ),
    )
}

function renderUnlockForm(
  h: Html.H<typeof SignInMessage.Type>,
  model: {
    readonly appKey: string
    readonly submitting: boolean
    readonly error: string | null
  },
) {
  return h.form
    .class('flex flex-col gap-4')
    .on('submit', SignInMessage.SubmittedUnlock())
    .children(
      h.div.class('flex flex-col gap-1.5').children(
        h.label.attrs({ for: 'unlock-key' }).class(labelClass()).children('Encryption key'),
        h.input
          .attrs({
            id: 'unlock-key',
            type: 'password',
            autocomplete: 'off',
            placeholder: 'Enter encryption key',
            readonly: model.submitting ? '' : undefined,
          })
          .value(model.appKey)
          .class(inputClass())
          .on('input', ({ value }) => SignInMessage.UpdatedAppKey({ value })),
      ),
      model.error ? FieldError(h, model.error) : null,
      h.button
        .attrs({ type: 'submit' })
        .disabled(model.submitting || !model.appKey)
        .class(buttonClass())
        .children(
          LockIcon(h, { className: 'mr-1.5 size-4' }),
          model.submitting ? 'Unlocking…' : 'Unlock',
        ),
    )
}

function renderLoginForm(
  h: Html.H<typeof SignInMessage.Type>,
  model: {
    readonly password: string
    readonly submitting: boolean
    readonly error: string | null
  },
) {
  return h.form
    .class('flex flex-col gap-4')
    .on('submit', SignInMessage.SubmittedLogin())
    .children(
      h.div.class('flex flex-col gap-1.5').children(
        h.label.attrs({ for: 'signin-password' }).class(labelClass('sr-only')).children('Password'),
        h.input
          .attrs({
            id: 'signin-password',
            type: 'password',
            autocomplete: 'current-password',
            placeholder: 'Password',
            readonly: model.submitting ? '' : undefined,
          })
          .value(model.password)
          .class(inputClass())
          .on('input', ({ value }) => SignInMessage.UpdatedPassword({ value })),
      ),
      model.error ? FieldError(h, model.error) : null,
      h.button
        .attrs({ type: 'submit' })
        .disabled(model.submitting || !model.password)
        .class(buttonClass())
        .children(model.submitting ? 'Signing in…' : 'Sign in'),
    )
}
