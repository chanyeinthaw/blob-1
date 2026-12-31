import { Api } from '@blob-1/client/api'
import { Session } from '@blob-1/client/session'
import { AuthState } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { BlobFace } from '~/components/BlobMark'
import { ArrowRightIcon, CopyIcon, KeyRoundIcon, LockIcon, RefreshCwIcon } from '~/components/icons'
import { FieldError } from '~/components/layout/Page'
import { Switch } from '~/components/ui/Switch'
import { buttonClass, inputClass, labelClass } from '~/components/ui/styles'
import { checkAuthState, markSignedIn } from '~/lib/session'
import { cn } from '~/lib/utils'

const SignInViewState = Schema.Union([AuthState, Schema.Literals(['loading', 'unreachable'])])
type SignInViewState = typeof SignInViewState.Type

export const SignInEvents = UiSchema.TaggedEnum({
  Authenticated: {},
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
  UpdatedAppKey: { value: Schema.String },
  UpdatedPassword: { value: Schema.String },
  UpdatedConfirm: { value: Schema.String },
  ClickedGenerateKey: {},
  ClickedCopyKey: {},
  ToggledSharing: { enabled: Schema.Boolean },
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
  args: { password: Schema.String, appKey: Schema.String, shareUsage: Schema.Boolean },
  success: SignInMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const session = yield* Session
      return ({ password, appKey, shareUsage }) =>
        session.setup(password, appKey, shareUsage).pipe(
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
    shareUsage: Schema.Boolean,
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
      shareUsage: true,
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
    UpdatedAppKey: ($, { value }) => $.evolve({ appKey: value }),
    UpdatedPassword: ($, { value }) => $.evolve({ password: value }),
    UpdatedConfirm: ($, { value }) => $.evolve({ confirmPassword: value }),
    ClickedGenerateKey: $ => $.evolve({ appKey: generateEncryptionKey() }),
    ClickedCopyKey: $ => $.run(CopyEncryptionKey.make({ value: $.model.appKey })),
    ToggledSharing: ($, { enabled }) => $.evolve({ shareUsage: enabled }),
    SubmittedSetup: $ => {
      if ($.model.password !== $.model.confirmPassword) {
        return $.evolve({ error: 'Passwords do not match.' })
      }
      return $.evolve({ submitting: true, error: null }).run(
        SubmitSetup.make({
          password: $.model.password,
          appKey: $.model.appKey,
          shareUsage: $.model.shareUsage,
        }),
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
  view: (h, model) => {
    const isLogin = !OTHER_STEPS.has(model.authState)
    const steps =
      model.authState === 'loading'
        ? h.p.class('text-center text-muted-foreground md:text-[13px]').children('Checking server…')
        : model.authState === 'unreachable'
          ? h.div.class('flex flex-col gap-3').children(
              FieldError(h, 'Cannot reach server.'),
              h.button
                .attrs({ type: 'button' })
                .class(buttonClass({ className: phoneMainButton }))
                .on('click', SignInMessage.ClickedRetry())
                .children('Retry'),
            )
          : model.authState === 'setup'
            ? renderSetupForm(h, model)
            : model.authState === 'locked'
              ? renderUnlockForm(h, model)
              : renderLoginForm(h, model)
    const mood =
      model.error !== null || model.authState === 'unreachable'
        ? 'sorry'
        : model.submitting || !isLogin
          ? 'awake'
          : 'asleep'
    // A phone has the face in the middle and the form at the end, over the keyboard.
    return h.main
      .class(
        'auth-page flex h-full w-full flex-col overflow-y-auto px-4 pt-[env(safe-area-inset-top)] pb-[max(0.75rem,env(safe-area-inset-bottom))] md:grid md:place-items-center md:py-16',
      )
      .children(
        h.div
          .class(
            'flex w-full flex-1 flex-col md:max-w-[360px] md:flex-none md:gap-5 md:rounded-[12px] md:border md:border-border md:bg-card md:p-6 md:shadow-[var(--shadow-dialog)]',
          )
          .children(
            h.div
              .class(
                'flex flex-1 flex-col items-center justify-center gap-5 py-6 md:gap-2.5 md:py-0',
              )
              .children(
                BlobFace(h, {
                  mood,
                  lively: mood !== 'sorry' && (model.submitting || isLogin),
                  className: 'size-[118px] text-primary md:size-14',
                }),
                h.h1
                  .class(
                    'text-[28px] font-semibold tracking-[-0.015em] text-foreground md:text-[18px] md:font-medium md:tracking-[-0.01em]',
                  )
                  .children(headingFor(model.authState)),
              ),
            steps,
          ),
      )
  },
})

/** The steps before signing in. */
const OTHER_STEPS = new Set<SignInViewState>(['loading', 'unreachable', 'setup', 'locked'])

const phoneMainButton = 'max-md:h-[52px] max-md:rounded-full max-md:text-[17px]'

function renderSetupForm(
  h: Html.H<typeof SignInMessage.Type>,
  model: {
    readonly appKey: string
    readonly password: string
    readonly confirmPassword: string
    readonly shareUsage: boolean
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
      h.div.class('flex items-center justify-between gap-3').children(
        h.span.class(labelClass()).children('Share anonymous usage data'),
        Switch(h, {
          key: 'share-usage',
          props: {
            checked: model.shareUsage,
            disabled: model.submitting,
            ariaLabel: 'Share anonymous usage data',
          },
          onEmit: {
            CheckedChanged: ({ checked }) => SignInMessage.ToggledSharing({ enabled: checked }),
          },
        }),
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
      model.error
        ? h.p
            .attrs({ role: 'alert' })
            .class('text-center text-[14px] text-destructive md:order-1 md:text-left md:text-xs')
            .children(model.error)
        : null,
      h.div
        .class(
          cn(
            'flex h-[54px] items-center gap-2 rounded-full border bg-card pr-1.5 pl-5 shadow-[0_4px_16px_rgba(0,0,0,0.06)] md:contents',
            model.error === null ? 'border-black/[0.09]' : 'border-destructive/50',
          ),
        )
        .children(
          h.label
            .attrs({ for: 'signin-password' })
            .class(labelClass('sr-only'))
            .children('Password'),
          h.input
            .attrs({
              id: 'signin-password',
              type: 'password',
              autocomplete: 'current-password',
              placeholder: 'Password',
              readonly: model.submitting ? '' : undefined,
            })
            .value(model.password)
            .class(
              inputClass(
                'max-md:h-full max-md:min-w-0 max-md:flex-1 max-md:border-0 max-md:bg-transparent max-md:px-0 max-md:text-[17px] max-md:shadow-none max-md:ring-0 max-md:outline-none',
              ),
            )
            .on('input', ({ value }) => SignInMessage.UpdatedPassword({ value })),
          h.button
            .attrs({ type: 'submit', 'aria-label': 'Sign in' })
            .disabled(model.submitting || !model.password)
            .class(
              buttonClass({
                className:
                  'max-md:size-[42px] max-md:shrink-0 max-md:rounded-full max-md:p-0 md:order-2',
              }),
            )
            .children(
              ArrowRightIcon(h, { className: 'size-5 md:hidden', strokeWidth: 2.2 }),
              h.span
                .class('hidden md:inline')
                .children(model.submitting ? 'Signing in…' : 'Sign in'),
            ),
        ),
    )
}
