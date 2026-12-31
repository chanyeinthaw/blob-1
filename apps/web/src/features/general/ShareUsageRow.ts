import { Api } from '@blob-1/client/api'
import { Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ActivityIcon } from '~/components/icons'
import { Switch } from '~/components/ui/Switch'
import { SharingQuery, queryValue } from '~/lib/queries'

const ShareUsageMessage = UiSchema.TaggedEnum({ Toggled: { enabled: Schema.Boolean } })

export class SetSharing extends Command.Service<SetSharing>()('telemetry/Set', {
  args: { enabled: Schema.Boolean },
  invalidates: () => [SharingQuery],
  optimistic: ({ enabled }) => [SharingQuery.patch({}, () => ({ enabled }))],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return args => api.request('telemetry.set', args).pipe(Effect.ignore)
    }),
  )
}

/** Whether the server sends the daily usage report, which README.md describes. */
export const ShareUsageRow = Html.component({
  name: 'ShareUsageRow',
  model: Schema.Struct({}),
  message: ShareUsageMessage,
  queries: { sharing: { query: SharingQuery, args: () => ({}) } },
}).make({
  init: () => ({}),
  update: {
    Toggled: ($, { enabled }) => $.run(SetSharing.make({ enabled }).pipe(Command.asNoop)),
  },
  view: h => {
    const enabled = queryValue(h.queries.sharing)?.enabled
    return h.div.class('flex items-center justify-between gap-4 px-4 py-3').children(
      h.div
        .class('flex min-w-0 items-center gap-3')
        .children(
          h.div
            .class(
              'grid size-8 shrink-0 place-items-center rounded-lg bg-secondary text-muted-foreground',
            )
            .children(ActivityIcon(h, { className: 'size-4' })),
          h.p
            .class('text-[17px] text-foreground md:text-[13px] md:font-medium')
            .children('Share anonymous usage data'),
        ),
      Switch(h, {
        key: 'switch',
        props: {
          checked: enabled ?? false,
          disabled: enabled === undefined,
          ariaLabel: 'Share anonymous usage data',
        },
        onEmit: {
          CheckedChanged: ({ checked }) => ShareUsageMessage.Toggled({ enabled: checked }),
        },
      }),
    )
  },
})
