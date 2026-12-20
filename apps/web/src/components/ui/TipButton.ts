import { Schema } from 'effect'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Tooltip, TooltipSide } from 'effect/ui/kit'

import {
  ArchiveIcon,
  ArrowUpRightIcon,
  CheckCheckIcon,
  CheckIcon,
  CopyIcon,
  CornerUpLeftIcon,
  DownloadIcon,
  ExternalLinkIcon,
  InboxIcon,
  KeyRoundIcon,
  Link2Icon,
  ListIcon,
  LogOutIcon,
  MessageSquareIcon,
  PackagePlusIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  RotateCwIcon,
  SettingsIcon,
  SquareIcon,
  TerminalIcon,
  XIcon,
  type IconRenderer,
} from '~/components/icons'
import { BlobTile } from '~/components/BlobMark'

import {
  type ButtonSize,
  type ButtonVariant,
  buttonClass,
  tooltipPopupClass,
  topLayerResetClass,
} from './styles'

export const TipIconName = Schema.Literals([
  'archive',
  'arrow-up-right',
  'blob',
  'check',
  'check-check',
  'copy',
  'corner-up-left',
  'download',
  'external-link',
  'inbox',
  'key-round',
  'link-2',
  'list',
  'logout',
  'message-square',
  'package-plus',
  'play',
  'plus',
  'refresh-cw',
  'rotate-ccw',
  'rotate-cw',
  'settings',
  'square',
  'terminal',
  'x',
])

export type TipIconName = typeof TipIconName.Type

function iconFor(name: Exclude<TipIconName, 'blob'>): IconRenderer {
  switch (name) {
    case 'archive':
      return ArchiveIcon
    case 'arrow-up-right':
      return ArrowUpRightIcon
    case 'check':
      return CheckIcon
    case 'check-check':
      return CheckCheckIcon
    case 'copy':
      return CopyIcon
    case 'corner-up-left':
      return CornerUpLeftIcon
    case 'download':
      return DownloadIcon
    case 'external-link':
      return ExternalLinkIcon
    case 'inbox':
      return InboxIcon
    case 'key-round':
      return KeyRoundIcon
    case 'link-2':
      return Link2Icon
    case 'list':
      return ListIcon
    case 'logout':
      return LogOutIcon
    case 'message-square':
      return MessageSquareIcon
    case 'package-plus':
      return PackagePlusIcon
    case 'play':
      return PlayIcon
    case 'plus':
      return PlusIcon
    case 'refresh-cw':
      return RefreshCwIcon
    case 'rotate-ccw':
      return RotateCcwIcon
    case 'rotate-cw':
      return RotateCwIcon
    case 'settings':
      return SettingsIcon
    case 'square':
      return SquareIcon
    case 'terminal':
      return TerminalIcon
    case 'x':
      return XIcon
  }
}

const TipButtonMessage = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  Clicked: {},
})

export const TipButtonEvents = UiSchema.TaggedEnum({
  Clicked: {},
})

const ButtonVariantSchema = Schema.Literals([
  'default',
  'outline',
  'secondary',
  'ghost',
  'destructive',
  'link',
])

const ButtonSizeSchema = Schema.Literals([
  'default',
  'xs',
  'sm',
  'lg',
  'icon',
  'icon-xs',
  'icon-sm',
  'icon-lg',
])

export const TipButton = Html.component({
  name: 'TipButton',
  props: Schema.Struct({
    tip: Schema.String,
    ariaLabel: Schema.String,
    icon: TipIconName,
    label: Schema.optional(Schema.String),
    variant: Schema.optional(ButtonVariantSchema),
    size: Schema.optional(ButtonSizeSchema),
    className: Schema.optional(Schema.String),
    iconClassName: Schema.optional(Schema.String),
    strokeWidth: Schema.optional(Schema.Finite),
    disabled: Schema.optional(Schema.Boolean),
    ariaPressed: Schema.optional(Schema.Boolean),
    side: Schema.optional(TooltipSide),
    sideOffset: Schema.optional(Schema.Finite),
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: TipButtonMessage,
  events: TipButtonEvents,
}).make({
  init: () => ({ open: false }),
  update: {
    Opened: () => ({ open: true }),
    Closed: () => ({ open: false }),
    Clicked: $ => $.set({ open: false }).emit(TipButtonEvents.Clicked()),
  },
  view: (h, model) => {
    const variant: ButtonVariant = h.props.variant ?? 'ghost'
    const size: ButtonSize = h.props.size ?? 'icon-xs'
    const iconName = h.props.icon
    const iconNode =
      iconName === 'blob'
        ? BlobTile(h, h.props.iconClassName)
        : iconFor(iconName)(h, {
            className: h.props.iconClassName,
            strokeWidth: h.props.strokeWidth ?? 1.75,
          })

    return Tooltip(h, {
      props: {
        open: model.open,
        delay: 300,
        side: h.props.side ?? 'top',
        sideOffset: h.props.sideOffset ?? 6,
      },
      onEmit: {
        RequestedOpen: () => TipButtonMessage.Opened(),
        RequestedClose: () => TipButtonMessage.Closed(),
      },
      view: tip =>
        h.span.class('inline-flex').children(
          tip
            .trigger(
              h.button
                .attrs({
                  type: 'button',
                  'aria-label': h.props.ariaLabel,
                  ...(h.props.ariaPressed !== undefined
                    ? { 'aria-pressed': h.props.ariaPressed ? 'true' : 'false' }
                    : {}),
                })
                .disabled(h.props.disabled === true)
                .on('click', TipButtonMessage.Clicked()),
            )
            .class(buttonClass({ variant, size, className: h.props.className }))
            .children(iconNode, h.props.label ?? null),
          tip
            .positioner(h.div)
            .class(topLayerResetClass)
            .children(tip.popup(h.div).class(tooltipPopupClass).children(h.props.tip)),
        ),
    })
  },
})

const TipLinkMessage = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
})

export const TipLink = Html.component({
  name: 'TipLink',
  props: Schema.Struct({
    href: Schema.String,
    tip: Schema.String,
    ariaLabel: Schema.String,
    icon: TipIconName,
    active: Schema.optional(Schema.Boolean),
    badge: Schema.optional(Schema.Finite),
    className: Schema.optional(Schema.String),
    iconClassName: Schema.optional(Schema.String),
    strokeWidth: Schema.optional(Schema.Finite),
    side: Schema.optional(TooltipSide),
    sideOffset: Schema.optional(Schema.Finite),
    external: Schema.optional(Schema.Boolean),
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: TipLinkMessage,
}).make({
  init: () => ({ open: false }),
  update: {
    Opened: () => ({ open: true }),
    Closed: () => ({ open: false }),
  },
  view: (h, model) => {
    const iconName = h.props.icon
    const unread = h.props.badge ?? 0
    const iconNode =
      iconName === 'blob'
        ? BlobTile(h, h.props.iconClassName)
        : iconFor(iconName)(h, {
            className: h.props.iconClassName,
            strokeWidth: h.props.strokeWidth ?? (h.props.active ? 2 : 1.75),
          })

    return Tooltip(h, {
      props: {
        open: model.open,
        delay: 300,
        side: h.props.side ?? 'right',
        sideOffset: h.props.sideOffset ?? 8,
      },
      onEmit: {
        RequestedOpen: () => TipLinkMessage.Opened(),
        RequestedClose: () => TipLinkMessage.Closed(),
      },
      view: tip =>
        h.span.class('inline-flex').children(
          tip
            .trigger(
              h.a.attrs({
                href: h.props.href,
                'aria-label': h.props.ariaLabel,
                ...(h.props.active ? { 'aria-current': 'page' } : {}),
                ...(h.props.external ? { target: '_blank', rel: 'noopener noreferrer' } : {}),
              }),
            )
            .class(h.props.className ?? '')
            .children(
              iconNode,
              unread > 0
                ? h.span
                    .attrs({ 'aria-hidden': 'true' })
                    .class(
                      'absolute top-0.5 right-0.5 flex min-w-3.5 items-center justify-center rounded-full bg-primary px-1 text-[9px] font-semibold leading-[14px] text-primary-foreground tabular-nums',
                    )
                    .children(unread > 99 ? '99+' : String(unread))
                : null,
            ),
          tip
            .positioner(h.div)
            .class(topLayerResetClass)
            .children(tip.popup(h.div).class(tooltipPopupClass).children(h.props.tip)),
        ),
    })
  },
})
