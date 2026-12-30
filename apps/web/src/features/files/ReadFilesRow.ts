import { Api } from '@blob-1/client/api'
import { Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { FolderIcon } from '~/components/icons'
import { Switch } from '~/components/ui/Switch'
import { FilesReadingQuery, queryValue } from '~/lib/queries'

const ReadFilesMessage = UiSchema.TaggedEnum({ Toggled: { enabled: Schema.Boolean } })

export class SetFilesReading extends Command.Service<SetFilesReading>()('files/SetReading', {
  args: { enabled: Schema.Boolean },
  invalidates: () => [FilesReadingQuery],
  optimistic: ({ enabled }) => [FilesReadingQuery.patch({}, () => ({ enabled }))],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return args => api.request('files.setReading', args).pipe(Effect.ignore)
    }),
  )
}

/** Whether the agent reads new files, so that it knows what is in them. */
export const ReadFilesRow = Html.component({
  name: 'ReadFilesRow',
  model: Schema.Struct({}),
  message: ReadFilesMessage,
  queries: { reading: { query: FilesReadingQuery, args: () => ({}) } },
}).make({
  init: () => ({}),
  update: {
    Toggled: ($, { enabled }) => $.run(SetFilesReading.make({ enabled }).pipe(Command.asNoop)),
  },
  view: h => {
    const enabled = queryValue(h.queries.reading)?.enabled
    return h.div.class('flex items-center justify-between gap-4 px-4 py-3').children(
      h.div
        .class('flex min-w-0 items-center gap-3')
        .children(
          h.div
            .class(
              'grid size-8 shrink-0 place-items-center rounded-lg bg-secondary text-muted-foreground',
            )
            .children(FolderIcon(h, { className: 'size-4' })),
          h.p
            .class('text-[17px] text-foreground md:text-[13px] md:font-medium')
            .children('Read my files'),
        ),
      Switch(h, {
        key: 'switch',
        props: {
          checked: enabled ?? true,
          disabled: enabled === undefined,
          ariaLabel: 'Read my files',
        },
        onEmit: {
          CheckedChanged: ({ checked }) => ReadFilesMessage.Toggled({ enabled: checked }),
        },
      }),
    )
  },
})
