import { Api } from '@blob-1/client/api'
import { ExtensionItem, ExtensionKind, ExtensionsPayload, SecretsPayload } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Dialog, Toaster } from 'effect/ui/kit'

import {
  CopyIcon,
  GlobeIcon,
  KeyRoundIcon,
  PlusIcon,
  RefreshCwIcon,
  TerminalIcon,
  XIcon,
} from '~/components/icons'
import {
  EmptyLine,
  FieldError,
  FieldRow,
  Page,
  PageError,
  panelClassName,
  tableRowHoverClassName,
} from '~/components/layout/Page'
import { PanelNavigation, ToolbarSearch } from '~/components/layout/PanelToolbar'
import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
import { Switch } from '~/components/ui/Switch'
import { TipButton } from '~/components/ui/TipButton'
import {
  buttonClass,
  dialogBackdropClass,
  dialogDescriptionClass,
  dialogFooterClass,
  dialogHeaderClass,
  dialogPopupClass,
  dialogTitleClass,
  dialogViewportClass,
  inputClass,
  sheetPopupClass,
} from '~/components/ui/styles'
import { SECRET_NAME } from '~/features/secrets/SecretsPage'
import { changeSubscription, formatApiError, notifyError, notifySuccess } from '~/lib/runtime'
import { cn } from '~/lib/utils'

const gridClassName = '@2xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)_118px_48px_156px]'

function extensionDotClass(state: ExtensionItem['state']): string {
  if (state === 'ready' || state === 'online') return 'bg-ok'
  if (state === 'waiting_for_secrets') return 'bg-destructive'
  return 'bg-ring'
}

function extensionStateLabel(extension: ExtensionItem): string {
  if (extension.state === 'ready') return 'Ready'
  if (extension.state === 'waiting_for_secrets') return 'Needs secrets'
  if (extension.state === 'online') {
    return extension.tools.length > 0 ? `Online · ${extension.tools.length} tools` : 'Online'
  }
  if (extension.state === 'starting') return 'Starting…'
  if (extension.state === 'stopped') return 'Stopped'
  if (extension.state === 'disabled') return 'Disabled'
  return 'Offline'
}

function runtimeLabel(extension: ExtensionItem) {
  return extension.kind === 'ui'
    ? 'Mini App'
    : extension.kind === 'local'
      ? `${extension.command ?? ''} ${extension.args.join(' ')}`.trim()
      : extension.kind === 'thread'
        ? 'Thread · extension.mjs'
        : 'Remote (/ws/extension)'
}

const ExtensionRegisterDraft = Schema.Struct({
  id: Schema.String,
  kind: ExtensionKind,
  command: Schema.optional(Schema.String),
  args: Schema.optional(Schema.Array(Schema.String)),
  cwd: Schema.optional(Schema.String),
  httpEnabled: Schema.Boolean,
  allowedSecrets: Schema.Array(Schema.String),
})

const ExtensionAction = Schema.Union([
  Schema.Struct({
    kind: Schema.Literals(['start', 'stop', 'restart', 'remove']),
    id: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal('setHttp'), id: Schema.String, enabled: Schema.Boolean }),
  Schema.Struct({ kind: Schema.Literal('rotateToken'), id: Schema.String }),
])

const MintedToken = Schema.Struct({ id: Schema.String, token: Schema.String })

const ExtensionsMessage = UiSchema.TaggedEnum({
  Loaded: { payload: ExtensionsPayload },
  LoadFailed: { error: Schema.String },
  RefreshRequested: {},
  UpdatedQuery: { value: Schema.String },
  SetRunningOnly: { running: Schema.Boolean },
  RunAction: { action: ExtensionAction },
  ActionDone: {
    extensions: Schema.NullOr(Schema.Array(ExtensionItem)),
    minted: Schema.NullOr(MintedToken),
  },
  DismissedToken: {},
  CopiedToken: {},
  OpenedAdd: {},
  ClosedAdd: {},
  SetAddField: {
    field: Schema.Literals(['id', 'command', 'argsText', 'cwd', 'secretsText']),
    value: Schema.String,
  },
  SetAddKind: { kind: ExtensionKind },
  SetAddHttp: { enabled: Schema.Boolean },
  SubmittedAdd: {},
  AddSucceeded: {
    extensions: Schema.Array(ExtensionItem),
    minted: Schema.NullOr(MintedToken),
  },
  AddFailed: { error: Schema.String },
  OpenedLogs: { id: Schema.String },
  ClosedLogs: {},
  LoadedLogs: { id: Schema.String, lines: Schema.Array(Schema.String) },
  LogsFailed: { id: Schema.String, error: Schema.String },
  OpenedSecrets: { extension: ExtensionItem },
  ClosedSecrets: {},
  LoadedStoredSecrets: { payload: SecretsPayload },
  ToggledAllowedSecret: { name: Schema.String, checked: Schema.Boolean },
  UpdatedSecretDraft: { value: Schema.String },
  AddedDraftSecrets: {},
  SubmittedSecrets: {},
  SecretsSaved: { extensions: Schema.Array(ExtensionItem) },
  SecretsFailed: { error: Schema.String },
})

export class FetchExtensions extends Command.Service<FetchExtensions>()('extensions/Fetch', {
  success: ExtensionsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return () =>
        api.request('extensions.list', {}).pipe(
          Effect.match({
            onSuccess: payload => ExtensionsMessage.Loaded({ payload }),
            onFailure: err => ExtensionsMessage.LoadFailed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class RunExtensionAction extends Command.Service<RunExtensionAction>()('extensions/Action', {
  args: { action: ExtensionAction },
  success: ExtensionsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const toaster = yield* Toaster
      return ({ action }) => {
        if (action.kind === 'rotateToken') {
          return api.request('extensions.rotateToken', { id: action.id }).pipe(
            Effect.matchEffect({
              onSuccess: res =>
                Effect.succeed(
                  ExtensionsMessage.ActionDone({
                    extensions: null,
                    minted: { id: action.id, token: res.token },
                  }),
                ),
              onFailure: err =>
                notifyError(toaster, formatApiError(err)).pipe(
                  Effect.as(ExtensionsMessage.ActionDone({ extensions: null, minted: null })),
                ),
            }),
          )
        }
        const write = (() => {
          switch (action.kind) {
            case 'start':
              return api.request('extensions.start', { id: action.id }).pipe(Effect.asVoid)
            case 'stop':
              return api.request('extensions.stop', { id: action.id }).pipe(Effect.asVoid)
            case 'restart':
              return api.request('extensions.restart', { id: action.id }).pipe(Effect.asVoid)
            case 'remove':
              return api.request('extensions.remove', { id: action.id }).pipe(Effect.asVoid)
            case 'setHttp':
              return api
                .request('extensions.setHttp', { id: action.id, enabled: action.enabled })
                .pipe(Effect.asVoid)
          }
        })()
        return write.pipe(
          Effect.andThen(() => api.request('extensions.list', {})),
          Effect.matchEffect({
            onSuccess: list =>
              Effect.succeed(
                ExtensionsMessage.ActionDone({ extensions: list.extensions, minted: null }),
              ),
            onFailure: err =>
              notifyError(toaster, formatApiError(err)).pipe(
                Effect.as(ExtensionsMessage.ActionDone({ extensions: null, minted: null })),
              ),
          }),
        )
      }
    }),
  )
}

export class RegisterExtension extends Command.Service<RegisterExtension>()('extensions/Register', {
  args: { draft: ExtensionRegisterDraft },
  success: ExtensionsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const toaster = yield* Toaster
      return ({ draft }) =>
        Effect.gen(function* () {
          const reply = yield* api.request('extensions.register', { ...draft, autoRestart: true })
          yield* notifySuccess(toaster, `Registered extension ${reply.id}`)
          const list = yield* api.request('extensions.list', {})
          return ExtensionsMessage.AddSucceeded({
            extensions: list.extensions,
            minted: reply.token ? { id: reply.id, token: reply.token } : null,
          })
        }).pipe(
          Effect.catch(err =>
            Effect.succeed(ExtensionsMessage.AddFailed({ error: formatApiError(err) })),
          ),
        )
    }),
  )
}

export class FetchExtensionLogs extends Command.Service<FetchExtensionLogs>()('extensions/Logs', {
  args: { id: Schema.String },
  success: ExtensionsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id }) =>
        api.request('extensions.logs', { id }).pipe(
          Effect.match({
            onSuccess: ({ lines }) => ExtensionsMessage.LoadedLogs({ id, lines }),
            onFailure: err => ExtensionsMessage.LogsFailed({ id, error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class FetchStoredSecretsForExtension extends Command.Service<FetchStoredSecretsForExtension>()(
  'extensions/FetchStoredSecrets',
  { success: ExtensionsMessage },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return () =>
        api.request('secrets.list', {}).pipe(
          Effect.match({
            onSuccess: payload => ExtensionsMessage.LoadedStoredSecrets({ payload }),
            onFailure: () =>
              ExtensionsMessage.LoadedStoredSecrets({ payload: { publicUrl: null, secrets: [] } }),
          }),
        )
    }),
  )
}

export class SaveExtensionSecrets extends Command.Service<SaveExtensionSecrets>()(
  'extensions/SaveSecrets',
  {
    args: { id: Schema.String, secrets: Schema.Array(Schema.String) },
    success: ExtensionsMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      const toaster = yield* Toaster
      return args =>
        api.request('extensions.setSecrets', args).pipe(
          Effect.tap(() => notifySuccess(toaster, 'Allowed secrets updated')),
          Effect.andThen(() => api.request('extensions.list', {})),
          Effect.match({
            onSuccess: list => ExtensionsMessage.SecretsSaved({ extensions: list.extensions }),
            onFailure: err => ExtensionsMessage.SecretsFailed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class CopyExtensionToken extends Command.Service<CopyExtensionToken>()(
  'extensions/CopyToken',
  {
    args: { token: Schema.String },
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const toaster = yield* Toaster
      return ({ token }) =>
        Effect.tryPromise(() => navigator.clipboard.writeText(token)).pipe(
          Effect.andThen(notifySuccess(toaster, 'Token copied')),
          Effect.ignore,
        )
    }),
  )
}

interface RegisterExtensionDraft {
  id: string
  kind: ExtensionKind
  httpEnabled: boolean
  allowedSecrets: Array<string>
  command?: string
  args?: Array<string>
  cwd?: string
}

interface ExtensionAddFormDraft {
  readonly id: string
  readonly kind: ExtensionKind
  readonly command: string
  readonly argsText: string
  readonly cwd: string
  readonly secretsText: string
  readonly httpEnabled: boolean
}

const EMPTY_ADD: ExtensionAddFormDraft = {
  id: '',
  kind: 'local',
  command: '',
  argsText: '',
  cwd: '',
  secretsText: '',
  httpEnabled: false,
}

export const ExtensionsPage = Html.component({
  name: 'ExtensionsPage',
  props: Schema.Struct({
    filter: Schema.optional(Schema.String),
  }),
  model: Schema.Struct({
    status: Schema.Literals(['loading', 'ready', 'error']),
    loadError: Schema.NullOr(Schema.String),
    extensions: Schema.Array(ExtensionItem),
    query: Schema.String,
    runningOnly: Schema.Boolean,
    busy: Schema.Boolean,
    mintedToken: Schema.NullOr(MintedToken),
    addOpen: Schema.Boolean,
    addSaving: Schema.Boolean,
    addError: Schema.NullOr(Schema.String),
    addDraft: Schema.Struct({
      id: Schema.String,
      kind: ExtensionKind,
      command: Schema.String,
      argsText: Schema.String,
      cwd: Schema.String,
      secretsText: Schema.String,
      httpEnabled: Schema.Boolean,
    }),
    logsId: Schema.NullOr(Schema.String),
    logsStatus: Schema.Literals(['idle', 'loading', 'ready', 'error']),
    logsLines: Schema.Array(Schema.String),
    logsError: Schema.NullOr(Schema.String),
    secretsExt: Schema.NullOr(ExtensionItem),
    storedSecrets: Schema.Array(Schema.String),
    allowedSecrets: Schema.Array(Schema.String),
    secretDraft: Schema.String,
    secretsSaving: Schema.Boolean,
    secretsError: Schema.NullOr(Schema.String),
  }),
  message: ExtensionsMessage,
}).make({
  init: $ =>
    $.set({
      status: 'loading',
      loadError: null,
      extensions: [],
      query: $.props.filter ?? '',
      runningOnly: false,
      busy: false,
      mintedToken: null,
      addOpen: false,
      addSaving: false,
      addError: null,
      addDraft: EMPTY_ADD,
      logsId: null,
      logsStatus: 'idle',
      logsLines: [],
      logsError: null,
      secretsExt: null,
      storedSecrets: [],
      allowedSecrets: [],
      secretDraft: '',
      secretsSaving: false,
      secretsError: null,
    }).run(FetchExtensions.make()),
  subscriptions: () => [changeSubscription('extensions', ExtensionsMessage.RefreshRequested())],
  update: {
    Loaded: ($, { payload }) =>
      $.evolve({ status: 'ready', loadError: null, extensions: payload.extensions }),
    LoadFailed: ($, { error }) =>
      $.model.status === 'ready' ? $.model : $.evolve({ status: 'error', loadError: error }),
    RefreshRequested: $ => $.run(FetchExtensions.make()),
    UpdatedQuery: ($, { value }) => $.evolve({ query: value }),
    SetRunningOnly: ($, { running }) => $.evolve({ runningOnly: running }),
    RunAction: ($, { action }) => $.evolve({ busy: true }).run(RunExtensionAction.make({ action })),
    ActionDone: ($, { extensions, minted }) =>
      $.evolve({
        busy: false,
        extensions: prev => extensions ?? prev,
        mintedToken: prev => minted ?? prev,
      }),
    DismissedToken: $ => $.evolve({ mintedToken: null }),
    CopiedToken: $ =>
      $.model.mintedToken
        ? $.run(CopyExtensionToken.make({ token: $.model.mintedToken.token }).pipe(Command.asNoop))
        : $.model,
    OpenedAdd: $ =>
      $.evolve({ addOpen: true, addSaving: false, addError: null, addDraft: EMPTY_ADD }),
    ClosedAdd: $ => $.evolve({ addOpen: false, addError: null }),
    SetAddField: ($, { field, value }) =>
      $.evolve({ addError: null, addDraft: d => ({ ...d, [field]: value }) }),
    SetAddKind: ($, { kind }) => $.evolve({ addError: null, addDraft: d => ({ ...d, kind }) }),
    SetAddHttp: ($, { enabled }) =>
      $.evolve({ addError: null, addDraft: d => ({ ...d, httpEnabled: enabled }) }),
    SubmittedAdd: $ => {
      const d = $.model.addDraft
      if (!d.id.trim() || (d.kind === 'local' && !d.command.trim())) return $.model
      const args = d.argsText.trim() ? d.argsText.trim().split(/\s+/) : []
      const allowedSecrets = d.secretsText
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
      const draft: RegisterExtensionDraft = {
        id: d.id.trim(),
        kind: d.kind,
        httpEnabled: d.kind !== 'ui' && d.httpEnabled,
        allowedSecrets: d.kind === 'ui' ? [] : allowedSecrets,
      }
      if (d.kind === 'local') {
        draft.command = d.command.trim()
        draft.args = args
        if (d.cwd.trim() !== '') draft.cwd = d.cwd.trim()
      }
      return $.evolve({ addSaving: true, addError: null }).run(RegisterExtension.make({ draft }))
    },
    AddSucceeded: ($, { extensions, minted }) =>
      $.evolve({
        addOpen: false,
        addSaving: false,
        addError: null,
        extensions,
        mintedToken: prev => minted ?? prev,
      }),
    AddFailed: ($, { error }) => $.evolve({ addSaving: false, addError: error }),
    OpenedLogs: ($, { id }) =>
      $.evolve({ logsId: id, logsStatus: 'loading', logsLines: [], logsError: null }).run(
        FetchExtensionLogs.make({ id }),
      ),
    ClosedLogs: $ => $.evolve({ logsId: null, logsStatus: 'idle', logsLines: [], logsError: null }),
    LoadedLogs: ($, { id, lines }) =>
      $.model.logsId === id
        ? $.evolve({ logsStatus: 'ready', logsLines: lines, logsError: null })
        : $.model,
    LogsFailed: ($, { id, error }) =>
      $.model.logsId === id ? $.evolve({ logsStatus: 'error', logsError: error }) : $.model,
    OpenedSecrets: ($, { extension }) =>
      $.evolve({
        secretsExt: extension,
        allowedSecrets: [...extension.allowedSecrets],
        secretDraft: '',
        secretsSaving: false,
        secretsError: null,
      }).run(FetchStoredSecretsForExtension.make()),
    ClosedSecrets: $ =>
      $.evolve({ secretsExt: null, secretDraft: '', secretsSaving: false, secretsError: null }),
    LoadedStoredSecrets: ($, { payload }) =>
      $.evolve({ storedSecrets: payload.secrets.map(s => s.name) }),
    ToggledAllowedSecret: ($, { name, checked }) =>
      $.evolve({
        allowedSecrets: current =>
          checked ? [...new Set([...current, name])] : current.filter(i => i !== name),
      }),
    UpdatedSecretDraft: ($, { value }) => $.evolve({ secretDraft: value }),
    AddedDraftSecrets: $ => {
      const names = $.model.secretDraft
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
      if (names.length === 0 || names.some(n => !SECRET_NAME.test(n))) return $.model
      return $.evolve({
        allowedSecrets: current => [...new Set([...current, ...names])],
        secretDraft: '',
      })
    },
    SubmittedSecrets: $ => {
      const ext = $.model.secretsExt
      if (!ext || $.model.secretsSaving) return $.model
      return $.evolve({ secretsSaving: true, secretsError: null }).run(
        SaveExtensionSecrets.make({ id: ext.id, secrets: $.model.allowedSecrets }),
      )
    },
    SecretsSaved: ($, { extensions }) =>
      $.evolve({ secretsExt: null, secretsSaving: false, secretsError: null, extensions }),
    SecretsFailed: ($, { error }) => $.evolve({ secretsSaving: false, secretsError: error }),
  },
  view: (h, model) => {
    if (model.status === 'loading') {
      return Page(h, { title: 'Extensions', width: 'full' }, EmptyLine(h, 'Loading…'))
    }
    if (model.status === 'error') {
      return Page(
        h,
        { title: 'Extensions', width: 'full' },
        PageError(
          h,
          model.loadError ?? 'Failed to load extensions',
          ExtensionsMessage.RefreshRequested(),
        ),
      )
    }

    const live = model.extensions.filter(e => e.processRunning || e.connected)
    const visible = (model.runningOnly ? live : model.extensions).filter(e =>
      (e.id + ' ' + e.name).toLowerCase().includes(model.query.trim().toLowerCase()),
    )

    return h.div.class(cn(panelClassName, 'flex-col')).children(
      PanelNavigation(
        h,
        h.div.class('flex min-w-0 flex-1 items-center gap-2 md:gap-3').children(
          h.h1
            .class('hidden shrink-0 truncate text-[13px] font-medium text-foreground md:block')
            .children('Extensions'),
          h.div
            .attrs({ role: 'tablist', 'aria-label': 'Extension filter' })
            .class('inline-flex h-7 items-center gap-0.5 rounded-[8px] bg-secondary p-0.5')
            .children(
              h.button
                .attrs({
                  type: 'button',
                  role: 'tab',
                  'aria-selected': !model.runningOnly ? 'true' : 'false',
                })
                .class(
                  cn(
                    'h-full rounded-[6px] px-2.5 text-[12px] font-medium transition-colors',
                    !model.runningOnly
                      ? 'bg-card text-foreground shadow-[var(--shadow-card)]'
                      : 'text-muted-foreground hover:text-foreground',
                  ),
                )
                .on('click', ExtensionsMessage.SetRunningOnly({ running: false }))
                .children(`All · ${model.extensions.length}`),
              h.button
                .attrs({
                  type: 'button',
                  role: 'tab',
                  'aria-selected': model.runningOnly ? 'true' : 'false',
                })
                .class(
                  cn(
                    'h-full rounded-[6px] px-2.5 text-[12px] font-medium transition-colors',
                    model.runningOnly
                      ? 'bg-card text-foreground shadow-[var(--shadow-card)]'
                      : 'text-muted-foreground hover:text-foreground',
                  ),
                )
                .on('click', ExtensionsMessage.SetRunningOnly({ running: true }))
                .children(`Live · ${live.length}`),
            ),
          h.div.class('ml-auto flex min-w-0 items-center gap-1.5').children(
            ToolbarSearch(h, {
              key: 'ext-search',
              props: { label: 'Filter extensions', value: model.query },
              onEmit: { Changed: ({ value }) => ExtensionsMessage.UpdatedQuery({ value }) },
            }),
            TipButton(h, {
              key: 'ext-refresh',
              props: {
                tip: 'Refresh extensions',
                ariaLabel: 'Refresh extensions',
                icon: 'refresh-cw',
                variant: 'ghost',
                size: 'icon-sm',
              },
              onEmit: { Clicked: () => ExtensionsMessage.RefreshRequested() },
            }),
            h.button
              .attrs({ type: 'button' })
              .class(buttonClass({ size: 'sm' }))
              .on('click', ExtensionsMessage.OpenedAdd())
              .children(PlusIcon(h, { className: 'size-3.5' }), 'Add'),
          ),
        ),
      ),
      h.div
        .class('scrollbar-gutter-both min-h-0 flex-1 overflow-auto px-4 pt-2 pb-10 md:px-6')
        .children(
          model.mintedToken !== null
            ? h.div
                .class(
                  'mb-5 flex items-center gap-2 rounded-[10px] border border-border bg-card px-3.5 py-2.5 text-xs shadow-[var(--shadow-card)]',
                )
                .children(
                  h.span
                    .class('font-medium text-muted-foreground')
                    .children(`Token · ${model.mintedToken.id}`),
                  h.code
                    .class('flex-1 truncate font-mono text-foreground')
                    .children(model.mintedToken.token),
                  h.button
                    .attrs({ type: 'button' })
                    .class(buttonClass({ variant: 'ghost', size: 'xs' }))
                    .on('click', ExtensionsMessage.CopiedToken())
                    .children(CopyIcon(h, { className: 'size-3.5' }), 'Copy'),
                  h.button
                    .attrs({ type: 'button' })
                    .class(buttonClass({ variant: 'ghost', size: 'xs' }))
                    .on('click', ExtensionsMessage.DismissedToken())
                    .children('Dismiss'),
                )
            : null,
          visible.length === 0
            ? EmptyLine(
                h,
                model.extensions.length > 0
                  ? 'No matching extensions.'
                  : 'No extensions registered.',
              )
            : h.div
                .class('@container')
                .children(
                  h.div
                    .class(
                      cn(
                        'hidden h-9 items-center gap-x-3 border-b border-border text-[12px] font-medium text-muted-foreground @2xl:grid',
                        gridClassName,
                      ),
                    )
                    .children(
                      h.span.children('Extension'),
                      h.span.children('Runtime'),
                      h.span.children('Status'),
                      h.span.class('text-right').children('HTTP'),
                      h.span,
                    ),
                  h.ul
                    .class('flex flex-col divide-y')
                    .children(visible.map(ext => renderExtensionRow(h, ext, model.busy))),
                ),
        ),
      renderAddExtensionDialog(h, model),
      renderExtensionLogsSheet(h, model),
      renderExtensionSecretsDialog(h, model),
    )
  },
})

function renderExtensionSecretWarning(
  h: Html.H<typeof ExtensionsMessage.Type>,
  extension: ExtensionItem,
) {
  if (extension.missingSecrets.length > 0) {
    return h.p
      .class('truncate text-[11px] text-destructive')
      .children(`Missing: ${extension.missingSecrets.join(', ')}`)
  }
  if (extension.unauthorizedSecrets.length > 0) {
    return h.p
      .class('truncate text-[11px] text-destructive')
      .children(`Unauthorized: ${extension.unauthorizedSecrets.join(', ')}`)
  }
  return null
}

function renderExtensionLocalControls(
  h: Html.H<typeof ExtensionsMessage.Type>,
  extension: ExtensionItem,
  disabled: boolean,
) {
  if (extension.processRunning) {
    return h.div.class('contents').children(
      TipButton(h, {
        key: `ext-restart-${extension.id}`,
        props: {
          tip: 'Restart',
          ariaLabel: `Restart ${extension.id}`,
          icon: 'rotate-cw',
          variant: 'ghost',
          size: 'icon-xs',
          disabled,
        },
        onEmit: {
          Clicked: () =>
            ExtensionsMessage.RunAction({ action: { kind: 'restart', id: extension.id } }),
        },
      }),
      TipButton(h, {
        key: `ext-stop-${extension.id}`,
        props: {
          tip: 'Stop',
          ariaLabel: `Stop ${extension.id}`,
          icon: 'square',
          variant: 'ghost',
          size: 'icon-xs',
          disabled,
        },
        onEmit: {
          Clicked: () =>
            ExtensionsMessage.RunAction({ action: { kind: 'stop', id: extension.id } }),
        },
      }),
    )
  }
  return TipButton(h, {
    key: `ext-start-${extension.id}`,
    props: {
      tip: 'Start',
      ariaLabel: `Start ${extension.id}`,
      icon: 'play',
      variant: 'ghost',
      size: 'icon-xs',
      disabled,
    },
    onEmit: {
      Clicked: () => ExtensionsMessage.RunAction({ action: { kind: 'start', id: extension.id } }),
    },
  })
}

function renderExtensionRow(
  h: Html.H<typeof ExtensionsMessage.Type>,
  extension: ExtensionItem,
  disabled: boolean,
) {
  return h.li
    .key(extension.id)
    .class(
      cn(
        '-mx-2 grid grid-cols-1 items-center gap-x-3 gap-y-2 rounded-[6px] px-2 py-2.5 @2xl:min-h-12 @2xl:py-2',
        gridClassName,
        tableRowHoverClassName,
      ),
    )
    .children(
      h.div
        .class('min-w-0')
        .children(
          h.div
            .class('flex items-center gap-2')
            .children(
              extension.kind !== 'remote'
                ? TerminalIcon(h, { className: 'size-3.5 shrink-0 text-muted-foreground' })
                : GlobeIcon(h, { className: 'size-3.5 shrink-0 text-muted-foreground' }),
              h.span
                .class('truncate font-mono text-sm font-medium text-foreground')
                .children(extension.id),
            ),
          extension.appError
            ? h.p.class('text-xs text-destructive').children(extension.appError)
            : null,
          extension.httpEnabled
            ? h.p
                .class('truncate pl-5.5 font-mono text-[11px] text-muted-foreground')
                .children(`/e/${extension.id}/`)
            : null,
        ),
      h.div
        .class('min-w-0')
        .children(
          h.p
            .class('truncate font-mono text-xs text-muted-foreground')
            .children(runtimeLabel(extension)),
          renderExtensionSecretWarning(h, extension),
        ),
      h.div
        .class('flex min-w-0 items-center gap-1.5 text-xs')
        .children(
          h.span
            .attrs({ 'aria-hidden': 'true' })
            .class(cn('size-1.5 shrink-0 rounded-full', extensionDotClass(extension.state))),
          h.span
            .class('truncate text-muted-foreground')
            .children(`${extensionStateLabel(extension)}${extension.home ? ' · Home' : ''}`),
        ),
      h.div.class('flex items-center gap-2 @2xl:justify-end').children(
        extension.kind !== 'ui'
          ? h.div.class('contents').children(
              h.span.class('text-xs text-muted-foreground @2xl:hidden').children('HTTP'),
              Switch(h, {
                key: `ext-http-${extension.id}`,
                props: {
                  checked: extension.httpEnabled,
                  disabled,
                  ariaLabel: `HTTP proxy for ${extension.id}`,
                },
                onEmit: {
                  CheckedChanged: ({ checked }) =>
                    ExtensionsMessage.RunAction({
                      action: { kind: 'setHttp', id: extension.id, enabled: checked },
                    }),
                },
              }),
            )
          : null,
      ),
      h.div.class('flex items-center justify-end gap-1').children(
        extension.kind === 'ui'
          ? h.button
              .attrs({ type: 'button' })
              .disabled(disabled)
              .class(buttonClass({ variant: 'ghost', size: 'xs' }))
              .on(
                'click',
                ExtensionsMessage.RunAction({
                  action: { kind: extension.enabled ? 'stop' : 'start', id: extension.id },
                }),
              )
              .children(extension.enabled ? 'Disable' : 'Enable')
          : extension.kind !== 'remote'
            ? h.div.class('contents').children(
                renderExtensionLocalControls(h, extension, disabled),
                TipButton(h, {
                  key: `ext-logs-${extension.id}`,
                  props: {
                    tip: 'Logs',
                    ariaLabel: `Logs for ${extension.id}`,
                    icon: 'terminal',
                    variant: 'ghost',
                    size: 'icon-xs',
                  },
                  onEmit: { Clicked: () => ExtensionsMessage.OpenedLogs({ id: extension.id }) },
                }),
              )
            : TipButton(h, {
                key: `ext-rot-${extension.id}`,
                props: {
                  tip: 'Rotate token',
                  ariaLabel: `Rotate token for ${extension.id}`,
                  icon: 'refresh-cw',
                  variant: 'ghost',
                  size: 'icon-xs',
                  disabled,
                },
                onEmit: {
                  Clicked: () =>
                    ExtensionsMessage.RunAction({
                      action: { kind: 'rotateToken', id: extension.id },
                    }),
                },
              }),
        extension.kind !== 'ui'
          ? TipButton(h, {
              key: `ext-sec-${extension.id}`,
              props: {
                tip: 'Allowed secrets',
                ariaLabel: `Secrets for ${extension.id}`,
                icon: 'key-round',
                variant: 'ghost',
                size: 'icon-xs',
                disabled,
              },
              onEmit: { Clicked: () => ExtensionsMessage.OpenedSecrets({ extension }) },
            })
          : null,
        extension.origin !== 'builtin'
          ? ConfirmDialog(h, {
              key: `ext-rm-${extension.id}`,
              props: {
                title: `Remove ${extension.id}?`,
                detail:
                  'Removes the registration and private KV store. Files and shared App KV stay on disk.',
                confirmLabel: 'Remove',
                triggerAriaLabel: `Remove ${extension.id}`,
                triggerVariant: 'ghost',
                triggerSize: 'icon-xs',
                icon: 'trash-2',
                tooltip: 'Remove extension',
                disabled,
                triggerClassName:
                  'text-muted-foreground hover:bg-destructive/10 hover:text-destructive',
              },
              onEmit: {
                Confirmed: () =>
                  ExtensionsMessage.RunAction({ action: { kind: 'remove', id: extension.id } }),
              },
            })
          : null,
      ),
    )
}

function renderAddExtensionLocalFields(
  h: Html.H<typeof ExtensionsMessage.Type>,
  d: { readonly command: string; readonly argsText: string; readonly cwd: string },
  saving: boolean,
) {
  return h.div.class('contents').children(
    FieldRow(
      h,
      { id: 'ext-cmd', label: 'Command' },
      h.input
        .attrs({ id: 'ext-cmd', placeholder: 'node' })
        .value(d.command)
        .disabled(saving)
        .class(inputClass('font-mono'))
        .on('input', ({ value }) => ExtensionsMessage.SetAddField({ field: 'command', value })),
    ),
    FieldRow(
      h,
      { id: 'ext-args', label: 'Args' },
      h.input
        .attrs({
          id: 'ext-args',
          placeholder: '/examples/reference-extension/extension.mjs',
        })
        .value(d.argsText)
        .disabled(saving)
        .class(inputClass('font-mono'))
        .on('input', ({ value }) => ExtensionsMessage.SetAddField({ field: 'argsText', value })),
    ),
    FieldRow(
      h,
      { id: 'ext-cwd', label: 'Directory' },
      h.input
        .attrs({
          id: 'ext-cwd',
          placeholder: 'Optional (defaults to workspace)',
        })
        .value(d.cwd)
        .disabled(saving)
        .class(inputClass('font-mono'))
        .on('input', ({ value }) => ExtensionsMessage.SetAddField({ field: 'cwd', value })),
    ),
  )
}

function renderAddExtensionFormFields(
  h: Html.H<typeof ExtensionsMessage.Type>,
  d: ExtensionAddFormDraft,
  saving: boolean,
  error: string | null,
) {
  const kinds: ReadonlyArray<{ readonly id: ExtensionKind; readonly label: string }> = [
    { id: 'ui', label: 'UI only' },
    { id: 'thread', label: 'Thread' },
    { id: 'local', label: 'Local' },
    { id: 'remote', label: 'Remote' },
  ]
  return h.form
    .class('space-y-1')
    .on('submit', ExtensionsMessage.SubmittedAdd())
    .children(
      FieldRow(
        h,
        { id: 'ext-id', label: 'ID' },
        h.input
          .attrs({ id: 'ext-id', placeholder: 'discord' })
          .value(d.id)
          .disabled(saving)
          .class(inputClass('font-mono'))
          .on('input', ({ value }) => ExtensionsMessage.SetAddField({ field: 'id', value })),
      ),
      FieldRow(
        h,
        { labelId: 'ext-kind-label', label: 'Kind' },
        h.div
          .attrs({ role: 'group', 'aria-labelledby': 'ext-kind-label' })
          .class('inline-flex h-9 items-center gap-0.5 rounded-full bg-muted p-[3px] md:h-8')
          .children(
            kinds.map(k =>
              h.button
                .key(k.id)
                .attrs({
                  type: 'button',
                  'aria-pressed': d.kind === k.id ? 'true' : 'false',
                })
                .disabled(saving)
                .class(
                  cn(
                    'h-full rounded-[6px] px-2.5 text-[12px] font-medium transition-colors',
                    d.kind === k.id
                      ? 'bg-card text-foreground shadow-[var(--shadow-card)]'
                      : 'text-muted-foreground hover:text-foreground',
                  ),
                )
                .on('click', ExtensionsMessage.SetAddKind({ kind: k.id }))
                .children(k.label),
            ),
          ),
      ),
      d.kind === 'local' ? renderAddExtensionLocalFields(h, d, saving) : null,
      d.kind !== 'ui'
        ? h.div.class('contents').children(
            FieldRow(
              h,
              { id: 'ext-secrets', label: 'Secrets' },
              h.input
                .attrs({
                  id: 'ext-secrets',
                  placeholder: 'Optional comma-separated names',
                })
                .value(d.secretsText)
                .disabled(saving)
                .class(inputClass('font-mono'))
                .on('input', ({ value }) =>
                  ExtensionsMessage.SetAddField({ field: 'secretsText', value }),
                ),
            ),
            FieldRow(
              h,
              { labelId: 'ext-http-label', label: 'HTTP proxy' },
              h.div.class('flex items-center gap-2.5').children(
                Switch(h, {
                  key: 'ext-add-http',
                  props: {
                    checked: d.httpEnabled,
                    disabled: saving,
                    ariaLabelledby: 'ext-http-label',
                  },
                  onEmit: {
                    CheckedChanged: ({ checked }) =>
                      ExtensionsMessage.SetAddHttp({ enabled: checked }),
                  },
                }),
                h.span
                  .class('font-mono text-xs text-muted-foreground')
                  .children(`/e/${d.id.trim() || '<id>'}/`),
              ),
            ),
          )
        : null,
      error ? FieldError(h, error) : null,
      h.div.class(`${dialogFooterClass} mt-4`).children(
        h.button
          .attrs({ type: 'button' })
          .disabled(saving)
          .class(buttonClass({ variant: 'ghost' }))
          .on('click', ExtensionsMessage.ClosedAdd())
          .children('Cancel'),
        h.button
          .attrs({ type: 'submit' })
          .disabled(saving || !d.id.trim() || (d.kind === 'local' && !d.command.trim()))
          .class(buttonClass())
          .children(saving ? 'Adding…' : 'Add'),
      ),
    )
}

function renderAddExtensionDialog(
  h: Html.H<typeof ExtensionsMessage.Type>,
  model: {
    readonly addOpen: boolean
    readonly addSaving: boolean
    readonly addError: string | null
    readonly addDraft: ExtensionAddFormDraft
  },
) {
  return Dialog(h, {
    props: { open: model.addOpen },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => ExtensionsMessage.ClosedAdd(),
      Settled: () => undefined,
    },
    view: dialog =>
      dialog.portal(h.div)?.children(
        dialog.backdrop(h.div)?.class(dialogBackdropClass) ?? null,
        dialog
          .viewport(h.div)
          .class(dialogViewportClass)
          .children(
            dialog
              .popup(h.div)
              .class(`${dialogPopupClass} sm:max-w-md`)
              .children(
                h.div
                  .class(dialogHeaderClass)
                  .children(dialog.title(h.h2).class(dialogTitleClass).children('Add extension')),
                renderAddExtensionFormFields(h, model.addDraft, model.addSaving, model.addError),
              ),
          ),
      ) ?? h.text(''),
  })
}

function renderExtensionLogsSheet(
  h: Html.H<typeof ExtensionsMessage.Type>,
  model: {
    readonly logsId: string | null
    readonly logsStatus: 'idle' | 'loading' | 'ready' | 'error'
    readonly logsLines: ReadonlyArray<string>
    readonly logsError: string | null
  },
) {
  const id = model.logsId
  return Dialog(h, {
    props: { open: id !== null },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => ExtensionsMessage.ClosedLogs(),
      Settled: () => undefined,
    },
    view: dialog =>
      dialog.portal(h.div)?.children(
        dialog.backdrop(h.div)?.class(dialogBackdropClass) ?? null,
        dialog
          .viewport(h.div)
          .class(dialogViewportClass)
          .children(
            dialog
              .popup(h.div)
              .class(`${sheetPopupClass} max-w-[36rem] p-0`)
              .children(
                id !== null
                  ? h.div.class('flex min-h-0 flex-1 flex-col').children(
                      h.div
                        .class(
                          'relative flex flex-col gap-1 border-b border-border px-5 py-4 pr-12',
                        )
                        .children(
                          h.div.class('flex items-center justify-between gap-2').children(
                            dialog
                              .title(h.h2)
                              .class('font-mono text-base font-medium')
                              .children(`Logs · ${id}`),
                            h.button
                              .attrs({ type: 'button' })
                              .class(buttonClass({ variant: 'outline', size: 'xs' }))
                              .on('click', ExtensionsMessage.OpenedLogs({ id }))
                              .children(RefreshCwIcon(h, { className: 'size-3' }), 'Refresh'),
                          ),
                          dialog
                            .description(h.p)
                            .class('text-sm text-muted-foreground')
                            .children('Recent stdout and stderr lines from the extension process.'),
                          dialog
                            .close(h.button.attrs({ type: 'button', 'aria-label': 'Close' }))
                            .class(
                              buttonClass({
                                variant: 'ghost',
                                size: 'icon-sm',
                                className: 'absolute top-3 right-3',
                              }),
                            )
                            .children(XIcon(h, { className: 'size-4' })),
                        ),
                      h.div
                        .class('min-h-0 flex-1 overflow-y-auto p-4')
                        .children(
                          model.logsStatus === 'loading'
                            ? EmptyLine(h, 'Loading…')
                            : model.logsStatus === 'error'
                              ? PageError(
                                  h,
                                  model.logsError ?? 'Failed to load logs',
                                  ExtensionsMessage.OpenedLogs({ id }),
                                )
                              : model.logsLines.length === 0
                                ? EmptyLine(h, 'No logs yet.')
                                : h.pre
                                    .class(
                                      'rounded-xl border border-border bg-muted/50 p-3 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap',
                                    )
                                    .children(model.logsLines.join('\n')),
                        ),
                    )
                  : null,
              ),
          ),
      ) ?? h.text(''),
  })
}

function renderSecretOptionsList(
  h: Html.H<typeof ExtensionsMessage.Type>,
  options: ReadonlyArray<string>,
  storedSecrets: ReadonlyArray<string>,
  allowedSecrets: ReadonlyArray<string>,
  saving: boolean,
) {
  if (options.length === 0) return null
  return h.div
    .class('max-h-[40dvh] divide-y overflow-y-auto overscroll-contain rounded-xl border')
    .children(
      options.map(name =>
        h.div
          .key(name)
          .class('flex min-h-11 items-center gap-3 px-3 py-2 hover:bg-muted/60')
          .children(
            h.span.class('flex-1 font-mono text-[13px] wrap-anywhere').children(name),
            !storedSecrets.includes(name)
              ? h.span.class('text-xs text-muted-foreground').children('Not stored')
              : null,
            Switch(h, {
              key: `ext-sec-sw-${name}`,
              props: {
                checked: allowedSecrets.includes(name),
                disabled: saving,
                ariaLabel: name,
              },
              onEmit: {
                CheckedChanged: ({ checked }) =>
                  ExtensionsMessage.ToggledAllowedSecret({ name, checked }),
              },
            }),
          ),
      ),
    )
}

function renderSecretDraftForm(
  h: Html.H<typeof ExtensionsMessage.Type>,
  opts: {
    readonly secretDraft: string
    readonly saving: boolean
    readonly names: ReadonlyArray<string>
    readonly invalid: boolean
    readonly error: string | null
  },
) {
  return h.div.class('contents').children(
    h.form
      .class('flex gap-2')
      .on('submit', ExtensionsMessage.AddedDraftSecrets())
      .children(
        h.input
          .attrs({
            'aria-label': 'Secret name',
            placeholder: 'Secret name',
            autocomplete: 'off',
            autocapitalize: 'none',
            spellcheck: 'false',
            'aria-invalid': opts.invalid ? 'true' : undefined,
          })
          .value(opts.secretDraft)
          .disabled(opts.saving)
          .class(inputClass('h-10 rounded-xl px-3 md:h-10'))
          .on('input', ({ value }) => ExtensionsMessage.UpdatedSecretDraft({ value })),
        h.button
          .attrs({ type: 'submit' })
          .disabled(opts.saving || opts.names.length === 0 || opts.invalid)
          .class(
            buttonClass({
              variant: 'secondary',
              className: 'h-10 rounded-xl px-3 md:h-10',
            }),
          )
          .children(PlusIcon(h, { className: 'size-3.5' }), 'Add'),
      ),
    opts.invalid ? FieldError(h, 'Invalid secret name') : null,
    opts.error ? FieldError(h, opts.error) : null,
  )
}

function renderExtensionSecretsDialog(
  h: Html.H<typeof ExtensionsMessage.Type>,
  model: {
    readonly secretsExt: ExtensionItem | null
    readonly storedSecrets: ReadonlyArray<string>
    readonly allowedSecrets: ReadonlyArray<string>
    readonly secretDraft: string
    readonly secretsSaving: boolean
    readonly secretsError: string | null
  },
) {
  const ext = model.secretsExt
  const names = model.secretDraft
    .split(',')
    .map(n => n.trim())
    .filter(Boolean)
  const invalid = names.some(n => !SECRET_NAME.test(n))
  const options = ext
    ? Array.from(
        new Set([
          ...ext.allowedSecrets,
          ...ext.unauthorizedSecrets,
          ...model.storedSecrets,
          ...model.allowedSecrets,
        ]),
      )
    : []
  const changed = ext
    ? model.allowedSecrets.length !== ext.allowedSecrets.length ||
      model.allowedSecrets.some(n => !ext.allowedSecrets.includes(n))
    : false

  return Dialog(h, {
    props: { open: ext !== null },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => ExtensionsMessage.ClosedSecrets(),
      Settled: () => undefined,
    },
    view: dialog =>
      dialog.portal(h.div)?.children(
        dialog.backdrop(h.div)?.class(dialogBackdropClass) ?? null,
        dialog
          .viewport(h.div)
          .class(dialogViewportClass)
          .children(
            dialog
              .popup(h.div)
              .class(`${dialogPopupClass} gap-5 rounded-[22px] p-5 sm:max-w-[400px]`)
              .children(
                ext !== null
                  ? h.div.class('contents').children(
                      h.div
                        .class('flex flex-row items-center gap-3')
                        .children(
                          h.span
                            .class(
                              'grid size-10 shrink-0 place-items-center rounded-xl bg-secondary',
                            )
                            .children(KeyRoundIcon(h, { className: 'size-5' })),
                          h.div
                            .class('min-w-0')
                            .children(
                              dialog.title(h.h2).class(dialogTitleClass).children('Secret access'),
                              dialog
                                .description(h.p)
                                .class(
                                  `${dialogDescriptionClass} mt-0.5 font-mono text-xs wrap-anywhere`,
                                )
                                .children(ext.id),
                            ),
                        ),
                      h.div.class('grid min-w-0 gap-3').children(
                        renderSecretOptionsList(
                          h,
                          options,
                          model.storedSecrets,
                          model.allowedSecrets,
                          model.secretsSaving,
                        ),
                        renderSecretDraftForm(h, {
                          secretDraft: model.secretDraft,
                          saving: model.secretsSaving,
                          names,
                          invalid,
                          error: model.secretsError,
                        }),
                      ),
                      h.div.class('flex flex-row justify-end gap-2').children(
                        h.button
                          .attrs({ type: 'button' })
                          .disabled(model.secretsSaving)
                          .class(buttonClass({ variant: 'ghost' }))
                          .on('click', ExtensionsMessage.ClosedSecrets())
                          .children('Cancel'),
                        h.button
                          .attrs({ type: 'button' })
                          .disabled(
                            model.secretsSaving || !changed || model.secretDraft.trim() !== '',
                          )
                          .class(buttonClass({ className: 'min-w-20' }))
                          .on('click', ExtensionsMessage.SubmittedSecrets())
                          .children(model.secretsSaving ? 'Saving…' : 'Save'),
                      ),
                    )
                  : null,
              ),
          ),
      ) ?? h.text(''),
  })
}
