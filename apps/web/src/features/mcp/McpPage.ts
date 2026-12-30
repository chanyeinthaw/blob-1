import { Api } from '@blob-1/client/api'
import { McpServerStatus } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Dialog } from 'effect/ui/kit'

import { lineIcon } from '~/components/Icon'
import { Link2Icon, PlusIcon, TerminalIcon } from '~/components/icons'
import {
  EmptyState,
  FieldError,
  FieldRow,
  Page,
  PageError,
  rowsClassName,
  tableRowHoverClassName,
} from '~/components/layout/Page'
import { TableSkeleton } from '~/components/layout/Skeleton'
import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
import { Switch } from '~/components/ui/Switch'
import { TipButton } from '~/components/ui/TipButton'
import {
  buttonClass,
  dialogBackdropClass,
  dialogFooterClass,
  dialogHeaderClass,
  dialogPopupClass,
  dialogTitleClass,
  dialogViewportClass,
  inputClass,
  textareaClass,
} from '~/components/ui/styles'
import { InvalidateQueries, McpQuery, queryErrorMessage, queryValue } from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'

const gridClassName = '@2xl:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)_148px_48px_124px]'
const codeModeGridClassName =
  '@2xl:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)_148px_48px_72px_124px]'

function mcpDotClass(status: string): string {
  if (status === 'connected') return 'bg-ok'
  if (status === 'error' || status === 'needs-login') return 'bg-destructive'
  return 'bg-ring'
}

function mcpStatusLabel(server: McpServerStatus): string {
  if (!server.enabled || server.status === 'disconnected') return 'Disabled'
  if (server.status === 'connected') {
    if (server.toolCount === undefined) return 'Connected'
    return `Connected · ${server.toolCount} ${server.toolCount === 1 ? 'tool' : 'tools'}`
  }
  if (server.status === 'connecting') return 'Connecting…'
  if (server.status === 'idle') return 'Standby'
  if (server.status === 'needs-login') return 'Needs sign-in'
  return 'Error'
}

function needsOauth(server: McpServerStatus): boolean {
  return (
    server.enabled &&
    server.transport === 'http' &&
    (server.status === 'needs-login' || (server.auth === 'oauth' && server.status !== 'connected'))
  )
}

function parseKeyValues(raw: string, separator: '=' | ':'): Record<string, string> | null {
  const result: Record<string, string> = {}
  const lines = raw
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
  for (const line of lines) {
    const idx = line.indexOf(separator)
    if (idx <= 0) return null
    const key = line.slice(0, idx).trim()
    const val = line.slice(idx + 1).trim()
    if (!key) return null
    result[key] = val
  }
  return result
}

const McpAddDraft = Schema.Struct({
  id: Schema.String,
  transport: Schema.Literals(['http', 'stdio']),
  url: Schema.optional(Schema.String),
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  command: Schema.optional(Schema.String),
  args: Schema.optional(Schema.Array(Schema.String)),
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
})

const McpMessage = UiSchema.TaggedEnum({
  RefreshRequested: {},
  ToggledEnabled: { id: Schema.String, enabled: Schema.Boolean },
  ToggledCodeMode: { id: Schema.String, enabled: Schema.Boolean },
  ClickedReconnect: { id: Schema.optional(Schema.String) },
  ClickedLogout: { id: Schema.String },
  RemovedServer: { id: Schema.String },
  ActionDone: {},
  OpenedAdd: {},
  ClosedAdd: {},
  SetDraftField: {
    field: Schema.Literals(['id', 'url', 'headers', 'command', 'args', 'env']),
    value: Schema.String,
  },
  SetDraftTransport: { transport: Schema.Literals(['http', 'stdio']) },
  SubmittedAdd: {},
  AddSucceeded: {},
  AddFailed: { error: Schema.String },
  ClickedOauthLogin: { id: Schema.String },
})

export class RunMcpAction extends Command.Service<RunMcpAction>()('mcp/Action', {
  args: {
    action: Schema.Union([
      Schema.Struct({
        kind: Schema.Literal('setEnabled'),
        id: Schema.String,
        enabled: Schema.Boolean,
      }),
      Schema.Struct({
        kind: Schema.Literal('setCodeMode'),
        id: Schema.String,
        enabled: Schema.Boolean,
      }),
      Schema.Struct({ kind: Schema.Literal('reconnect'), id: Schema.optional(Schema.String) }),
      Schema.Struct({ kind: Schema.Literal('logout'), id: Schema.String }),
      Schema.Struct({ kind: Schema.Literal('remove'), id: Schema.String }),
    ]),
  },
  success: McpMessage,
  invalidates: () => [McpQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ action }) => {
        const write = (() => {
          switch (action.kind) {
            case 'setEnabled':
              return api.request('mcp.setEnabled', { id: action.id, enabled: action.enabled })
            case 'setCodeMode':
              return api.request('mcp.setCodeMode', { id: action.id, enabled: action.enabled })
            case 'reconnect':
              return api.request('mcp.reconnect', action.id ? { id: action.id } : {})
            case 'logout':
              return api.request('mcp.logout', { id: action.id })
            case 'remove':
              return api.request('mcp.remove', { id: action.id })
          }
        })()
        return write.pipe(
          Effect.match({
            onSuccess: () => McpMessage.ActionDone(),
            onFailure: () => McpMessage.ActionDone(),
          }),
        )
      }
    }),
  )
}

export class AddMcpServer extends Command.Service<AddMcpServer>()('mcp/Add', {
  args: { draft: McpAddDraft },
  success: McpMessage,
  invalidates: () => [McpQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ draft }) =>
        api.request('mcp.add', { ...draft, enabled: true }).pipe(
          Effect.match({
            onSuccess: () => McpMessage.AddSucceeded(),
            onFailure: err => McpMessage.AddFailed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

const NavigateOauthCommand = Command.make(
  'mcp/OauthLogin',
  { args: { id: Schema.String } },
  ({ id }) =>
    Effect.sync(() => {
      window.location.href = `/api/mcp/login?server=${encodeURIComponent(id)}`
    }),
)

interface HttpMcpDraft {
  id: string
  transport: 'http'
  url: string
  headers?: Record<string, string>
}

interface StdioMcpDraft {
  id: string
  transport: 'stdio'
  command: string
  args?: Array<string>
  env?: Record<string, string>
}

interface McpFormDraft {
  readonly id: string
  readonly transport: 'http' | 'stdio'
  readonly url: string
  readonly headers: string
  readonly command: string
  readonly args: string
  readonly env: string
}

const EMPTY_DRAFT: McpFormDraft = {
  id: '',
  transport: 'http',
  url: '',
  headers: '',
  command: '',
  args: '',
  env: '',
}

export const McpPage = Html.component({
  name: 'McpPage',
  model: Schema.Struct({
    busy: Schema.Boolean,
    addOpen: Schema.Boolean,
    addSaving: Schema.Boolean,
    addError: Schema.NullOr(Schema.String),
    draft: Schema.Struct({
      id: Schema.String,
      transport: Schema.Literals(['http', 'stdio']),
      url: Schema.String,
      headers: Schema.String,
      command: Schema.String,
      args: Schema.String,
      env: Schema.String,
    }),
  }),
  message: McpMessage,
  queries: {
    mcp: {
      query: McpQuery,
      args: () => ({}),
    },
  },
}).make({
  init: () => ({
    busy: false,
    addOpen: false,
    addSaving: false,
    addError: null,
    draft: EMPTY_DRAFT,
  }),
  update: {
    RefreshRequested: $ => $.run(InvalidateQueries.make({ keys: ['mcp'] }).pipe(Command.asNoop)),
    ToggledEnabled: ($, { id, enabled }) =>
      $.evolve({ busy: true }).run(
        RunMcpAction.make({ action: { kind: 'setEnabled', id, enabled } }),
      ),
    ToggledCodeMode: ($, { id, enabled }) =>
      $.evolve({ busy: true }).run(
        RunMcpAction.make({ action: { kind: 'setCodeMode', id, enabled } }),
      ),
    ClickedReconnect: ($, { id }) =>
      $.evolve({ busy: true }).run(
        RunMcpAction.make({
          action: id !== undefined ? { kind: 'reconnect', id } : { kind: 'reconnect' },
        }),
      ),
    ClickedLogout: ($, { id }) =>
      $.evolve({ busy: true }).run(RunMcpAction.make({ action: { kind: 'logout', id } })),
    RemovedServer: ($, { id }) =>
      $.evolve({ busy: true }).run(RunMcpAction.make({ action: { kind: 'remove', id } })),
    ActionDone: $ => $.evolve({ busy: false }),
    OpenedAdd: $ =>
      $.evolve({ addOpen: true, addSaving: false, addError: null, draft: EMPTY_DRAFT }),
    ClosedAdd: $ => $.evolve({ addOpen: false, addError: null }),
    SetDraftField: ($, { field, value }) =>
      $.evolve({ addError: null, draft: d => ({ ...d, [field]: value }) }),
    SetDraftTransport: ($, { transport }) =>
      $.evolve({ addError: null, draft: d => ({ ...d, transport }) }),
    SubmittedAdd: $ => {
      const d = $.model.draft
      if (d.transport === 'http') {
        const headers = d.headers.trim() ? parseKeyValues(d.headers, ':') : undefined
        if (headers === null) {
          return $.evolve({ addError: 'Headers must be one "Name: Value" per line.' })
        }
        const draft: HttpMcpDraft = {
          id: d.id.trim(),
          transport: 'http',
          url: d.url.trim(),
        }
        if (headers !== undefined) draft.headers = headers
        return $.evolve({ addSaving: true, addError: null }).run(AddMcpServer.make({ draft }))
      }
      const env = d.env.trim() ? parseKeyValues(d.env, '=') : undefined
      if (env === null) {
        return $.evolve({ addError: 'Env vars must be one "KEY=VALUE" per line.' })
      }
      const args = d.args.trim() ? d.args.trim().split(/\s+/) : undefined
      const draft: StdioMcpDraft = {
        id: d.id.trim(),
        transport: 'stdio',
        command: d.command.trim(),
      }
      if (args !== undefined) draft.args = args
      if (env !== undefined) draft.env = env
      return $.evolve({ addSaving: true, addError: null }).run(AddMcpServer.make({ draft }))
    },
    AddSucceeded: $ => $.evolve({ addOpen: false, addSaving: false, addError: null }),
    AddFailed: ($, { error }) => $.evolve({ addSaving: false, addError: error }),
    ClickedOauthLogin: ($, { id }) => $.run(NavigateOauthCommand.make({ id }).pipe(Command.asNoop)),
  },
  view: (h, model) => {
    const isEmpty = queryValue(h.queries.mcp)?.servers.length === 0
    const add = h.button
      .attrs({ type: 'button' })
      .class(buttonClass({ size: 'sm' }))
      .on('click', McpMessage.OpenedAdd())
      .children(PlusIcon(h, { className: 'size-3.5' }), 'Add server')
    const actions = h.div.class('contents').children(
      TipButton(h, {
        key: 'refresh-mcp',
        props: {
          tip: 'Refresh servers',
          ariaLabel: 'Refresh servers',
          icon: 'refresh-cw',
          variant: 'ghost',
          size: 'icon-sm',
        },
        onEmit: { Clicked: () => McpMessage.ClickedReconnect({}) },
      }),
      isEmpty ? null : add,
    )

    const result = h.queries.mcp
    const data = queryValue(result)
    if (data === undefined) {
      if (AsyncResult.isFailure(result)) {
        const message = queryErrorMessage(result, 'Failed to load MCP servers')
        return Page(
          h,
          { title: 'MCP', width: 'full' },
          PageError(h, message, McpMessage.RefreshRequested()),
        )
      }
      return Page(h, { title: 'MCP', width: 'full' }, TableSkeleton(h))
    }

    const servers = data.servers
    const hasCodeMode = servers.some(server => server.inCodeMode !== undefined)
    const d = model.draft
    const canSubmitAdd =
      !model.addSaving &&
      d.id.trim() !== '' &&
      (d.transport === 'http' ? d.url.trim() !== '' : d.command.trim() !== '')

    return Page(
      h,
      { title: 'MCP', width: 'full', actions },
      h.div.class('contents').children(
        servers.length === 0
          ? EmptyState(h, { icon: lineIcon('mcp'), text: 'No MCP servers yet', action: add })
          : h.div
              .class('@container')
              .children(
                h.div
                  .class(
                    cn(
                      'hidden h-9 items-center gap-x-3 border-b border-border text-[12px] font-medium text-muted-foreground @2xl:grid',
                      hasCodeMode ? codeModeGridClassName : gridClassName,
                    ),
                  )
                  .children(
                    h.span.children('Server'),
                    h.span.children('Target'),
                    h.span.children('Status'),
                    h.span.class('text-right').children('On'),
                    hasCodeMode ? h.span.class('text-right').children('Code mode') : null,
                    h.span,
                  ),
                h.ul
                  .class(rowsClassName)
                  .children(servers.map(server => renderMcpRow(h, server, model.busy))),
              ),
        Dialog(h, {
          props: { open: model.addOpen },
          onEmit: {
            RequestedOpen: () => undefined,
            RequestedClose: () => McpMessage.ClosedAdd(),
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
                        .children(
                          dialog.title(h.h2).class(dialogTitleClass).children('Add MCP server'),
                        ),
                      h.form
                        .class('space-y-1')
                        .on('submit', McpMessage.SubmittedAdd())
                        .children(
                          FieldRow(
                            h,
                            { id: 'mcp-id', label: 'ID' },
                            h.input
                              .attrs({ id: 'mcp-id', placeholder: 'linear' })
                              .value(d.id)
                              .disabled(model.addSaving)
                              .class(inputClass('font-mono'))
                              .on('input', ({ value }) =>
                                McpMessage.SetDraftField({ field: 'id', value }),
                              ),
                          ),
                          FieldRow(
                            h,
                            { labelId: 'mcp-transport-label', label: 'Transport' },
                            h.div
                              .attrs({ role: 'group', 'aria-labelledby': 'mcp-transport-label' })
                              .class(
                                'inline-flex h-7 items-center gap-0.5 rounded-[8px] bg-secondary p-0.5',
                              )
                              .children(
                                (['http', 'stdio'] as const).map(t =>
                                  h.button
                                    .key(t)
                                    .attrs({
                                      type: 'button',
                                      'aria-pressed': d.transport === t ? 'true' : 'false',
                                    })
                                    .disabled(model.addSaving)
                                    .class(
                                      cn(
                                        'h-full rounded-[6px] px-2.5 text-[12px] font-medium transition-colors',
                                        d.transport === t
                                          ? 'bg-card text-foreground shadow-[var(--shadow-card)]'
                                          : 'text-muted-foreground hover:text-foreground',
                                      ),
                                    )
                                    .on('click', McpMessage.SetDraftTransport({ transport: t }))
                                    .children(t === 'http' ? 'HTTP' : 'Stdio'),
                                ),
                              ),
                          ),
                          d.transport === 'http'
                            ? h.div.class('contents').children(
                                FieldRow(
                                  h,
                                  { id: 'mcp-url', label: 'URL' },
                                  h.input
                                    .attrs({
                                      id: 'mcp-url',
                                      placeholder: 'https://mcp.example.com/mcp',
                                    })
                                    .value(d.url)
                                    .disabled(model.addSaving)
                                    .class(inputClass('font-mono'))
                                    .on('input', ({ value }) =>
                                      McpMessage.SetDraftField({ field: 'url', value }),
                                    ),
                                ),
                                FieldRow(
                                  h,
                                  { id: 'mcp-headers', label: 'Headers' },
                                  h.textarea
                                    .attrs({
                                      id: 'mcp-headers',
                                      rows: '2',
                                      placeholder: 'Optional (Name: Value per line)',
                                    })
                                    .value(d.headers)
                                    .disabled(model.addSaving)
                                    .class(textareaClass('font-mono text-xs'))
                                    .on('input', ({ value }) =>
                                      McpMessage.SetDraftField({ field: 'headers', value }),
                                    ),
                                ),
                              )
                            : h.div.class('contents').children(
                                FieldRow(
                                  h,
                                  { id: 'mcp-cmd', label: 'Command' },
                                  h.input
                                    .attrs({ id: 'mcp-cmd', placeholder: 'npx' })
                                    .value(d.command)
                                    .disabled(model.addSaving)
                                    .class(inputClass('font-mono'))
                                    .on('input', ({ value }) =>
                                      McpMessage.SetDraftField({ field: 'command', value }),
                                    ),
                                ),
                                FieldRow(
                                  h,
                                  { id: 'mcp-args', label: 'Args' },
                                  h.input
                                    .attrs({
                                      id: 'mcp-args',
                                      placeholder: '-y @modelcontextprotocol/server-...',
                                    })
                                    .value(d.args)
                                    .disabled(model.addSaving)
                                    .class(inputClass('font-mono'))
                                    .on('input', ({ value }) =>
                                      McpMessage.SetDraftField({ field: 'args', value }),
                                    ),
                                ),
                                FieldRow(
                                  h,
                                  { id: 'mcp-env', label: 'Env' },
                                  h.textarea
                                    .attrs({
                                      id: 'mcp-env',
                                      rows: '2',
                                      placeholder: 'Optional (KEY=VALUE per line)',
                                    })
                                    .value(d.env)
                                    .disabled(model.addSaving)
                                    .class(textareaClass('font-mono text-xs'))
                                    .on('input', ({ value }) =>
                                      McpMessage.SetDraftField({ field: 'env', value }),
                                    ),
                                ),
                              ),
                          model.addError ? FieldError(h, model.addError) : null,
                          h.div.class(`${dialogFooterClass} mt-4`).children(
                            h.button
                              .attrs({ type: 'button' })
                              .disabled(model.addSaving)
                              .class(buttonClass({ variant: 'ghost' }))
                              .on('click', McpMessage.ClosedAdd())
                              .children('Cancel'),
                            h.button
                              .attrs({ type: 'submit' })
                              .disabled(!canSubmitAdd)
                              .class(buttonClass())
                              .children(model.addSaving ? 'Adding…' : 'Add'),
                          ),
                        ),
                    ),
                ),
            ) ?? h.text(''),
        }),
      ),
    )
  },
})

/** Whether tasks call the server from code mode programs. Present only while code mode is on. */
function renderCodeModeSwitch(
  h: Html.H<typeof McpMessage.Type>,
  server: McpServerStatus,
  busy: boolean,
) {
  if (server.inCodeMode === undefined) return null
  return h.div.class('flex items-center gap-2 @2xl:justify-end').children(
    Switch(h, {
      key: `mcp-code-${server.id}`,
      props: {
        checked: server.inCodeMode,
        disabled: busy,
        ariaLabel: `Code mode for ${server.id}`,
      },
      onEmit: {
        CheckedChanged: ({ checked }) =>
          McpMessage.ToggledCodeMode({ id: server.id, enabled: checked }),
      },
    }),
    h.span.class('text-[14px] text-muted-foreground md:text-xs @2xl:hidden').children('Code mode'),
  )
}

function renderMcpRow(h: Html.H<typeof McpMessage.Type>, server: McpServerStatus, busy: boolean) {
  const target = server.url ?? `${server.command ?? ''} ${(server.args ?? []).join(' ')}`.trim()
  return h.li
    .key(server.id)
    .class(
      cn(
        'grid grid-cols-1 items-center gap-x-3 gap-y-2 px-4 py-3 md:-mx-2 md:rounded-[6px] md:px-2 md:py-2 @2xl:min-h-11 @2xl:py-1.5',
        server.inCodeMode === undefined ? gridClassName : codeModeGridClassName,
        tableRowHoverClassName,
      ),
    )
    .children(
      h.div
        .class('flex min-w-0 items-center gap-2')
        .children(
          server.transport === 'http'
            ? Link2Icon(h, { className: 'size-3.5 shrink-0 text-muted-foreground' })
            : TerminalIcon(h, { className: 'size-3.5 shrink-0 text-muted-foreground' }),
          h.span
            .class('truncate md:font-mono text-[17px] text-foreground md:text-sm md:font-medium')
            .children(server.id),
        ),
      h.div
        .class('min-w-0')
        .children(
          h.p
            .class('truncate font-mono text-[14px] text-muted-foreground md:text-xs')
            .children(target),
          server.error
            ? h.p
                .attrs({ role: 'alert' })
                .class('mt-0.5 truncate text-xs text-destructive')
                .children(server.error)
            : null,
        ),
      h.div
        .class('flex min-w-0 items-center gap-1.5 text-xs')
        .children(
          h.span
            .attrs({ 'aria-hidden': 'true' })
            .class(
              cn(
                'size-1.5 shrink-0 rounded-full',
                server.enabled ? mcpDotClass(server.status) : 'bg-ring',
              ),
            ),
          h.span.class('truncate text-muted-foreground').children(mcpStatusLabel(server)),
        ),
      h.div.class('flex @2xl:justify-end').children(
        Switch(h, {
          key: `mcp-sw-${server.id}`,
          props: { checked: server.enabled, disabled: busy, ariaLabel: `Enable ${server.id}` },
          onEmit: {
            CheckedChanged: ({ checked }) =>
              McpMessage.ToggledEnabled({ id: server.id, enabled: checked }),
          },
        }),
      ),
      renderCodeModeSwitch(h, server, busy),
      h.div.class('flex items-center justify-end gap-1').children(
        needsOauth(server)
          ? TipButton(h, {
              key: `mcp-oauth-${server.id}`,
              props: {
                tip: 'OAuth login',
                ariaLabel: `Sign in to ${server.id}`,
                icon: 'external-link',
                variant: 'ghost',
                size: 'icon-xs',
              },
              onEmit: { Clicked: () => McpMessage.ClickedOauthLogin({ id: server.id }) },
            })
          : server.transport === 'http' && server.auth === 'oauth' && server.status === 'connected'
            ? TipButton(h, {
                key: `mcp-logout-${server.id}`,
                props: {
                  tip: 'Sign out',
                  ariaLabel: `Clear OAuth token for ${server.id}`,
                  icon: 'logout',
                  variant: 'ghost',
                  size: 'icon-xs',
                  disabled: busy,
                },
                onEmit: { Clicked: () => McpMessage.ClickedLogout({ id: server.id }) },
              })
            : null,
        TipButton(h, {
          key: `mcp-reconn-${server.id}`,
          props: {
            tip: 'Reconnect',
            ariaLabel: `Reconnect ${server.id}`,
            icon: 'refresh-cw',
            variant: 'ghost',
            size: 'icon-xs',
            disabled: busy,
          },
          onEmit: { Clicked: () => McpMessage.ClickedReconnect({ id: server.id }) },
        }),
        ConfirmDialog(h, {
          key: `mcp-rm-${server.id}`,
          props: {
            title: `Remove ${server.id}?`,
            detail: 'Its configuration and OAuth credentials will be deleted.',
            confirmLabel: 'Remove',
            triggerAriaLabel: `Remove ${server.id}`,
            triggerVariant: 'ghost',
            triggerSize: 'icon-xs',
            icon: 'trash-2',
            tooltip: 'Remove server',
            disabled: busy,
            triggerClassName:
              'text-muted-foreground hover:bg-destructive/10 hover:text-destructive',
          },
          onEmit: { Confirmed: () => McpMessage.RemovedServer({ id: server.id }) },
        }),
      ),
    )
}
