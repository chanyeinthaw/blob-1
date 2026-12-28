import { Api } from '@blob-1/client/api'
import { Effect, Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { FieldRow } from '~/components/layout/Page'
import { Switch } from '~/components/ui/Switch'
import { FileCopyingQuery, queryValue } from '~/lib/queries'

const CopyFilesMessage = UiSchema.TaggedEnum({ Toggled: { enabled: Schema.Boolean } })

export class SetFileCopying extends Command.Service<SetFileCopying>()('backups/SetCopying', {
  args: { enabled: Schema.Boolean },
  invalidates: () => [FileCopyingQuery],
  optimistic: ({ enabled }) => [FileCopyingQuery.patch({}, () => ({ enabled }))],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return args => api.request('backups.setCopying', args).pipe(Effect.ignore)
    }),
  )
}

/** Whether the owner's files are copied to the backup storage. It applies at once, apart from the form. */
export const CopyFilesRow = Html.component({
  name: 'CopyFilesRow',
  model: Schema.Struct({}),
  message: CopyFilesMessage,
  queries: { copying: { query: FileCopyingQuery, args: () => ({}) } },
}).make({
  init: () => ({}),
  update: {
    Toggled: ($, { enabled }) => $.run(SetFileCopying.make({ enabled }).pipe(Command.asNoop)),
  },
  view: h => {
    const enabled = queryValue(h.queries.copying)?.enabled
    return FieldRow(
      h,
      { labelId: 'bk-files-label', label: 'Back up files' },
      Switch(h, {
        key: 'switch',
        props: {
          checked: enabled ?? true,
          disabled: enabled === undefined,
          ariaLabelledby: 'bk-files-label',
        },
        onEmit: {
          CheckedChanged: ({ checked }) => CopyFilesMessage.Toggled({ enabled: checked }),
        },
      }),
    )
  },
})
