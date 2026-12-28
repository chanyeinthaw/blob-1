import { Api } from '@blob-1/client/api'
import { Duration, Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { CheckIcon, CopyIcon, LaptopIcon, XIcon } from '~/components/icons'
import { buttonClass } from '~/components/ui/styles'
import { MachinesQuery, queryValue } from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'

const ConnectMessage = UiSchema.TaggedEnum({
  Renewed: {},
  Started: { command: Schema.String, expiresAt: Schema.Finite },
  Expired: { command: Schema.String },
  ClickedCopy: {},
  Copied: { ok: Schema.Boolean },
  ClickedDismiss: {},
  ClickedClose: {},
  Failed: { error: Schema.String },
})

const ConnectEvents = UiSchema.TaggedEnum({ Closed: {} })

export class StartMachineCode extends Command.Service<StartMachineCode>()('machines/StartCode', {
  args: { ask: Schema.NullOr(Schema.String) },
  success: ConnectMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ ask }) =>
        api
          .request('machines.startCode', {
            url: window.location.origin,
            ask: ask ?? undefined,
          })
          .pipe(
            Effect.match({
              onSuccess: reply => ConnectMessage.Started(reply),
              onFailure: err => ConnectMessage.Failed({ error: formatApiError(err) }),
            }),
          )
    }),
  )
}

export class DismissMachine extends Command.Service<DismissMachine>()('machines/Dismiss', {
  args: { id: Schema.String },
  success: ConnectMessage,
  invalidates: () => [MachinesQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return args =>
        api.request('machines.dismiss', args).pipe(
          Effect.match({
            onSuccess: () => ConnectMessage.ClickedClose(),
            onFailure: err => ConnectMessage.Failed({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

const CopyCommand = Command.make(
  'machines/CopyCommand',
  { args: { command: Schema.String } },
  ({ command }) =>
    Effect.isSuccess(Effect.tryPromise(() => navigator.clipboard.writeText(command))).pipe(
      Effect.map(ok => ConnectMessage.Copied({ ok })),
    ),
)

const Expire = Command.make(
  'machines/Expire',
  { args: { command: Schema.String, expiresAt: Schema.Finite } },
  ({ command, expiresAt }) =>
    Effect.sleep(Duration.millis(Math.max(0, expiresAt * 1000 - Date.now()))).pipe(
      Effect.as(ConnectMessage.Expired({ command })),
    ),
)

/** The command that connects a computer, until one has joined. `ask` is the agent's offer it answers. */
export const ConnectMachine = Html.component({
  name: 'ConnectMachine',
  props: Schema.Struct({ ask: Schema.NullOr(Schema.String), reason: Schema.String }),
  model: Schema.Struct({
    command: Schema.NullOr(Schema.String),
    expired: Schema.Boolean,
    copied: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    /** The machines there were before. */
    known: Schema.Array(Schema.String),
  }),
  message: ConnectMessage,
  events: ConnectEvents,
  queries: { machines: { query: MachinesQuery, args: () => ({}) } },
}).make({
  init: $ =>
    $.set({ command: null, expired: false, copied: false, error: null, known: [] }).run(
      StartMachineCode.make({ ask: $.props.ask }),
    ),
  update: {
    Renewed: $ =>
      $.evolve({ command: null, expired: false, copied: false, error: null }).run(
        StartMachineCode.make({ ask: $.props.ask }),
      ),
    Started: ($, { command, expiresAt }) =>
      $.evolve({
        command,
        known: queryValue($.queries.machines)?.machines.map(machine => machine.name) ?? [],
      }).run(Expire.make({ command, expiresAt })),
    Expired: ($, { command }) =>
      $.model.command === command ? $.evolve({ expired: true, copied: false }) : $.model,
    ClickedCopy: $ =>
      $.model.command === null ? $.model : $.run(CopyCommand.make({ command: $.model.command })),
    Copied: ($, { ok }) =>
      ok ? $.evolve({ copied: true, error: null }) : $.evolve({ error: 'Could not copy' }),
    ClickedDismiss: $ =>
      $.props.ask === null
        ? $.emit(ConnectEvents.Closed())
        : $.run(DismissMachine.make({ id: $.props.ask })),
    ClickedClose: $ => $.emit(ConnectEvents.Closed()),
    Failed: ($, { error }) => $.evolve({ error }),
  },
  view: (h, model) => {
    const joined =
      model.command === null
        ? undefined
        : queryValue(h.queries.machines)?.machines.find(
            machine => !model.known.includes(machine.name),
          )
    const title = joined === undefined ? 'Connect a machine' : `${joined.name} is connected`
    return h.div
      .attrs({ role: 'group', 'aria-label': title })
      .class(
        'pointer-events-auto flex max-h-[60dvh] w-[460px] max-w-full flex-col gap-3 self-start overflow-y-auto rounded-[18px] border border-border bg-card p-4 shadow-[var(--shadow-popover)] md:rounded-[12px]',
      )
      .children(
        h.div.class('flex items-center gap-2').children(
          joined === undefined
            ? LaptopIcon(h, { className: 'size-4 shrink-0 text-primary md:size-3.5' })
            : CheckIcon(h, { className: 'size-4 shrink-0 text-emerald-600 md:size-3.5' }),
          h.h2
            .attrs({ 'aria-live': 'polite' })
            .class('min-w-0 flex-1 truncate text-[15px] font-semibold md:text-[13px]')
            .children(title),
          h.button
            .attrs({ type: 'button', 'aria-label': 'Close' })
            .class(buttonClass({ variant: 'ghost', size: 'icon-xs' }))
            .on('click', ConnectMessage.ClickedClose())
            .children(XIcon(h, { className: 'size-3.5 text-muted-foreground' })),
        ),
        joined === undefined ? commandPart(h, h.props.reason, model) : null,
        model.error === null
          ? null
          : h.p
              .attrs({ role: 'alert' })
              .class('text-[13px] text-destructive md:text-xs')
              .children(model.error),
        h.div
          .class('flex items-center justify-end gap-2')
          .children(
            ...(joined === undefined
              ? [
                  h.props.ask === null
                    ? null
                    : textButton(h, 'Dismiss', 'ghost', ConnectMessage.ClickedDismiss()),
                  mainButton(h, model),
                ]
              : [textButton(h, 'Done', 'default', ConnectMessage.ClickedClose())]),
          ),
      )
  },
})

type H = Html.H<typeof ConnectMessage.Type>

interface CommandState {
  readonly command: string | null
  readonly expired: boolean
  readonly copied: boolean
  readonly error: string | null
}

function commandPart(h: H, reason: string, { command, expired }: CommandState) {
  return h.div
    .class('flex flex-col gap-3')
    .children(
      reason === ''
        ? null
        : h.p.class('text-[14px] text-muted-foreground md:text-[13px]').children(reason),
      command === null
        ? h.div.attrs({ 'aria-hidden': 'true' }).class('h-[92px] rounded-[8px] bg-muted')
        : h.code
            .class(
              cn(
                'rounded-[8px] bg-muted p-2.5 font-mono text-[13px] leading-6 [overflow-wrap:anywhere] whitespace-pre-wrap select-all md:text-xs md:leading-6',
                expired && 'line-through opacity-50',
              ),
            )
            .children(command),
      command === null
        ? null
        : h.p
            .class('text-[13px] text-muted-foreground md:text-xs')
            .children(
              expired
                ? 'This command is too old.'
                : 'Run it on the other computer within 10 minutes. The agent can then do there whatever you can.',
            ),
    )
}

function textButton(
  h: H,
  label: string,
  variant: 'default' | 'ghost',
  message: typeof ConnectMessage.Type,
) {
  return h.button
    .key(label)
    .attrs({ type: 'button' })
    .class(buttonClass({ variant }))
    .on('click', message)
    .children(label)
}

/** Copies the command, or makes a new one when there is none that works. */
function mainButton(h: H, { command, expired, copied, error }: CommandState) {
  if (expired || (command === null && error !== null))
    return textButton(h, 'New command', 'default', ConnectMessage.Renewed())
  return h.button
    .key('copy')
    .attrs({ type: 'button' })
    .disabled(command === null)
    .class(buttonClass())
    .on('click', ConnectMessage.ClickedCopy())
    .children(
      (copied ? CheckIcon : CopyIcon)(h, { className: 'size-3.5' }),
      copied ? 'Copied' : 'Copy',
    )
}
