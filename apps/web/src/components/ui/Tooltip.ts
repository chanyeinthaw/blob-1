import { Schema } from 'effect'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Tooltip, TooltipSide } from 'effect/ui/kit'

import { tooltipPopupClass, topLayerResetClass } from './styles'

const TipMessage = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
})

export const TextTooltip = Html.component({
  name: 'TextTooltip',
  props: Schema.Struct({
    label: Schema.String,
    tip: Schema.String,
    className: Schema.optional(Schema.String),
    dateTime: Schema.optional(Schema.String),
    side: Schema.optional(TooltipSide),
    sideOffset: Schema.optional(Schema.Finite),
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: TipMessage,
}).make({
  init: () => ({ open: false }),
  update: {
    Opened: () => ({ open: true }),
    Closed: () => ({ open: false }),
  },
  view: (h, model) =>
    Tooltip(h, {
      props: {
        open: model.open,
        delay: 300,
        side: h.props.side ?? 'top',
        sideOffset: h.props.sideOffset ?? 6,
      },
      onEmit: {
        RequestedOpen: () => TipMessage.Opened(),
        RequestedClose: () => TipMessage.Closed(),
      },
      view: tip =>
        h.span.class('inline-flex').children(
          tip
            .trigger(
              h.button.attrs({
                type: 'button',
                tabIndex: '-1',
              }),
            )
            .class(h.props.className ?? 'cursor-default text-inherit')
            .children(
              h.props.dateTime !== undefined
                ? h.time.attrs({ dateTime: h.props.dateTime }).children(h.props.label)
                : h.props.label,
            ),
          tip
            .positioner(h.div)
            .class(topLayerResetClass)
            .children(tip.popup(h.div).class(tooltipPopupClass).children(h.props.tip)),
        ),
    }),
})
