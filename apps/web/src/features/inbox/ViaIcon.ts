import { CatchUpVia } from '@blob-1/contracts'
import { Schema } from 'effect'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Tooltip } from 'effect/ui/kit'

import { GlobeIcon, MessageSquareIcon, PlugIcon, PuzzleIcon } from '~/components/icons'
import { tooltipPopupClass, topLayerResetClass } from '~/components/ui/styles'

/** Has to match `via_look` in the Mac app and `ViaIcon` on the iPhone. */
const looks = {
  discord: { icon: MessageSquareIcon, label: 'Discord' },
  app: { icon: PlugIcon, label: 'Slack app' },
  browser: { icon: GlobeIcon, label: "Blob-1's browser" },
  extension: { icon: PuzzleIcon, label: 'Browser extension' },
} satisfies Record<CatchUpVia, { icon: typeof PlugIcon; label: string }>

const ViaMessage = UiSchema.TaggedEnum({ Opened: {}, Closed: {} })

/** How Blob-1 reads a server, which tells two connections of the same workspace apart. */
export const ViaIcon = Html.component({
  name: 'ViaIcon',
  props: Schema.Struct({ via: CatchUpVia }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: ViaMessage,
}).make({
  init: () => ({ open: false }),
  update: {
    Opened: () => ({ open: true }),
    Closed: () => ({ open: false }),
  },
  view: (h, model) => {
    const { icon, label } = looks[h.props.via]
    return Tooltip(h, {
      props: { open: model.open, delay: 300, side: 'top', sideOffset: 6 },
      onEmit: {
        RequestedOpen: () => ViaMessage.Opened(),
        RequestedClose: () => ViaMessage.Closed(),
      },
      view: tip =>
        h.span.class('inline-flex shrink-0').children(
          tip
            .trigger(h.button.attrs({ type: 'button', tabIndex: '-1', 'aria-label': label }))
            .class('inline-flex cursor-default')
            .children(icon(h, { className: 'size-3' })),
          tip
            .positioner(h.div)
            .class(topLayerResetClass)
            .children(tip.popup(h.div).class(tooltipPopupClass).children(label)),
        ),
    })
  },
})
