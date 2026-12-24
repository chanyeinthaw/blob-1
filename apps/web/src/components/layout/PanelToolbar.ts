import { Schema } from 'effect'
import { UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Popover } from 'effect/ui/kit'

import { ListFilterIcon, SearchIcon } from '~/components/icons'
import {
  buttonClass,
  inputClass,
  popoverPopupClass,
  topLayerResetClass,
} from '~/components/ui/styles'

export function PanelNavigation<M, R = never>(h: Html.H<M>, children: View.Content<M, R>) {
  return h.header
    .class(
      '@container/bar flex min-h-[52px] shrink-0 flex-wrap items-center gap-x-2 gap-y-2 border-b border-border/80 bg-background px-4 py-1.5 md:h-[38px] md:min-h-[38px] md:flex-nowrap md:gap-x-3 md:border-0 md:bg-transparent md:px-0 md:py-0',
    )
    .children(children)
}

const SearchPopoverMessage = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  Changed: { value: Schema.String },
})

export const SearchPopoverEvents = UiSchema.TaggedEnum({
  Changed: { value: Schema.String },
})

export const ToolbarSearch = Html.component({
  name: 'ToolbarSearch',
  props: Schema.Struct({
    label: Schema.String,
    value: Schema.String,
    active: Schema.optional(Schema.Boolean),
    hasExtra: Schema.optional(Schema.Boolean),
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: SearchPopoverMessage,
  events: SearchPopoverEvents,
}).make({
  init: () => ({ open: false }),
  update: {
    Opened: () => ({ open: true }),
    Closed: () => ({ open: false }),
    Changed: ($, { value }) => $.emit(SearchPopoverEvents.Changed({ value })),
  },
  view: (h, model) => {
    const searchInput = h.div.class('relative min-w-0 @md/bar:w-48').children(
      SearchIcon(h, {
        className:
          'pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground',
        strokeWidth: 1.75,
      }),
      h.input
        .attrs({
          type: 'search',
          'aria-label': h.props.label,
          placeholder: h.props.label,
        })
        .value(h.props.value)
        .class(inputClass('rounded-[7px] bg-card pl-8 select-text md:h-7 md:text-[13px]'))
        .on('input', ({ value }) => SearchPopoverMessage.Changed({ value })),
    )

    return h.div.class('flex min-w-0 items-center gap-1.5').children(
      h.div.class('hidden min-w-0 items-center gap-1.5 @md/bar:flex').children(searchInput),
      Popover(h, {
        props: {
          open: model.open,
          align: 'end',
          sideOffset: 6,
        },
        onEmit: {
          RequestedOpen: () => SearchPopoverMessage.Opened(),
          RequestedClose: () => SearchPopoverMessage.Closed(),
          Settled: () => undefined,
        },
        view: pop =>
          h.div.class('@md/bar:hidden').children(
            pop
              .trigger({
                element: h.button.attrs({
                  type: 'button',
                  'aria-label': h.props.label,
                }),
              })
              .class(
                buttonClass({
                  variant: h.props.active || h.props.value.trim() ? 'outline' : 'ghost',
                  size: 'icon-sm',
                }),
              )
              .children(
                h.props.hasExtra
                  ? ListFilterIcon(h, { className: 'size-4', strokeWidth: 1.75 })
                  : SearchIcon(h, { className: 'size-4', strokeWidth: 1.75 }),
              ),
            pop.portal(h.div)?.children(
              pop
                .positioner(h.div)
                .class(topLayerResetClass)
                .children(
                  pop
                    .popup(h.div.attrs({ 'aria-label': h.props.label }))
                    .class(`${popoverPopupClass} grid w-64 max-w-(--available-width) gap-2`)
                    .children(searchInput),
                ),
            ) ?? null,
          ),
      }),
    )
  },
})
