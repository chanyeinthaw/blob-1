import { Api } from '@blob-1/client/api'
import type { SharedItem } from '@blob-1/contracts'
import { Effect, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { Link2Icon } from '~/components/icons'
import {
  EmptyState,
  FieldError,
  Page,
  PageError,
  tableRowHoverClassName,
} from '~/components/layout/Page'
import { TableSkeleton } from '~/components/layout/Skeleton'
import { ConfirmDialog } from '~/components/ui/ConfirmDialog'
import { TipButton } from '~/components/ui/TipButton'
import { InvalidateQueries, SharedItemsQuery, queryErrorMessage, queryValue } from '~/lib/queries'
import { formatApiError } from '~/lib/runtime'
import { cn } from '~/lib/utils'

const gridClassName =
  'grid grid-cols-[minmax(0,1fr)_72px] items-center gap-x-3 md:grid-cols-[minmax(0,1fr)_90px_130px_72px]'

const SharingMessage = UiSchema.TaggedEnum({
  RefreshRequested: {},
  Removed: { id: Schema.String },
  Done: { error: Schema.NullOr(Schema.String) },
  Copied: { url: Schema.String },
})

export class RemoveSharedItem extends Command.Service<RemoveSharedItem>()('sharing/Remove', {
  args: { id: Schema.String },
  success: SharingMessage,
  invalidates: () => [SharedItemsQuery],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api
      return ({ id }) =>
        api.request('share.remove', { id }).pipe(
          Effect.match({
            onSuccess: () => SharingMessage.Done({ error: null }),
            onFailure: err => SharingMessage.Done({ error: formatApiError(err) }),
          }),
        )
    }),
  )
}

export class CopySharedLink extends Command.Service<CopySharedLink>()('sharing/CopyLink', {
  args: { url: Schema.String },
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ url }) =>
      Effect.tryPromise(() => navigator.clipboard.writeText(url)).pipe(Effect.ignore),
    ),
  )
}

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function dateLabel(ts: number): string {
  return new Date(ts * 1000).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

export const SharingPage = Html.component({
  name: 'SharingPage',
  model: Schema.Struct({
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: SharingMessage,
  queries: {
    shared: {
      query: SharedItemsQuery,
      args: () => ({}),
    },
  },
}).make({
  init: () => ({ busy: false, error: null }),
  update: {
    RefreshRequested: $ => $.run(InvalidateQueries.make({ keys: ['share'] }).pipe(Command.asNoop)),
    Removed: ($, { id }) => $.set({ busy: true, error: null }).run(RemoveSharedItem.make({ id })),
    Done: ($, { error }) => $.set({ busy: false, error }),
    Copied: ($, { url }) => $.run(CopySharedLink.make({ url }).pipe(Command.asNoop)),
  },
  view: (h, model) => {
    const result = h.queries.shared
    const data = queryValue(result)
    if (data === undefined) {
      if (AsyncResult.isFailure(result)) {
        const message = queryErrorMessage(result, 'Failed to load shared files')
        return Page(
          h,
          { title: 'Sharing', width: 'full' },
          PageError(h, message, SharingMessage.RefreshRequested()),
        )
      }
      return Page(h, { title: 'Sharing', width: 'full' }, TableSkeleton(h))
    }

    const row = (item: SharedItem) =>
      h.li
        .key(item.id)
        .class(
          cn(gridClassName, '-mx-2 min-h-11 rounded-[6px] px-2 py-1.5', tableRowHoverClassName),
        )
        .children(
          h.a
            .attrs({ href: item.url, target: '_blank', rel: 'noreferrer' })
            .class('truncate text-sm font-medium text-foreground hover:underline')
            .children(item.name),
          h.span
            .class('hidden text-xs text-muted-foreground tabular-nums md:block')
            .children(sizeLabel(item.size)),
          h.span
            .class('hidden text-xs text-muted-foreground tabular-nums md:block')
            .children(dateLabel(item.updatedAt)),
          h.div.class('flex justify-end gap-1').children(
            TipButton(h, {
              key: `share-copy-${item.id}`,
              props: {
                tip: 'Copy link',
                ariaLabel: `Copy the link to ${item.name}`,
                icon: 'copy',
                variant: 'ghost',
                size: 'icon-xs',
              },
              onEmit: { Clicked: () => SharingMessage.Copied({ url: item.url }) },
            }),
            ConfirmDialog(h, {
              key: `share-remove-${item.id}`,
              props: {
                title: `Stop sharing ${item.name}?`,
                detail: 'Its link stops working.',
                confirmLabel: 'Stop sharing',
                triggerAriaLabel: `Stop sharing ${item.name}`,
                triggerVariant: 'ghost',
                triggerSize: 'icon-xs',
                icon: 'trash-2',
                tooltip: 'Stop sharing',
                disabled: model.busy,
                triggerClassName:
                  'text-muted-foreground hover:bg-destructive/10 hover:text-destructive',
              },
              onEmit: { Confirmed: () => SharingMessage.Removed({ id: item.id }) },
            }),
          ),
        )

    return Page(
      h,
      { title: 'Sharing', width: 'full' },
      h.div
        .class('contents')
        .children(
          model.error !== null ? h.div.class('mb-3').children(FieldError(h, model.error)) : null,
          data.items.length === 0
            ? EmptyState(h, { icon: Link2Icon, text: 'Nothing is shared' })
            : h.div.children(
                h.div
                  .class(
                    cn(
                      gridClassName,
                      'h-9 border-b border-border text-[12px] font-medium text-muted-foreground',
                    ),
                  )
                  .children(
                    h.span.children('Name'),
                    h.span.class('hidden md:block').children('Size'),
                    h.span.class('hidden md:block').children('Shared'),
                    h.span,
                  ),
                h.ul.class('flex flex-col divide-y').children(data.items.map(row)),
              ),
        ),
    )
  },
})
