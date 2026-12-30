import type { Html } from 'effect/ui/html'

import { cn } from '~/lib/utils'

export interface ShownProvider {
  readonly id: string
  readonly name?: string | undefined
  readonly account?: string | null | undefined
  readonly api: string
}

export const providerName = (provider: ShownProvider) => provider.name ?? provider.id

/** The provider's name and, for ChatGPT, whose account it is. */
export const providerLabel = (provider: ShownProvider) =>
  provider.account ? `${providerName(provider)} · ${provider.account}` : providerName(provider)

const CHATGPT =
  'M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z'
const OPENCODE = 'M21.6 24H2.4V0h19.2v24zM16.8 4.8H7.2v14.4h9.6V4.8z'

const hasLogo = (provider: ShownProvider) =>
  provider.account != null || provider.api === 'opencode-go'

const letters = (provider: ShownProvider) =>
  providerName(provider)
    .toUpperCase()
    .replaceAll(/[^\p{L}\p{N}]/gu, '')

/**
 * The letters for a provider without a logo of its own: the first of its name, or two when another one
 * starts with the same. Has to match `providerMark` on the iPhone and `provider_mark` in the Mac app.
 */
function providerMark(provider: ShownProvider, all: ReadonlyArray<ShownProvider>): string {
  const own = letters(provider)
  const same = all
    .filter(other => other.id !== provider.id && !hasLogo(other))
    .map(letters)
    .filter(other => other[0] === own[0])
  if (same.length === 0) return own.slice(0, 1)
  return same.some(other => other.slice(0, 2) === own.slice(0, 2))
    ? own.slice(0, 1) + own.slice(-1)
    : own.slice(0, 2)
}

/**
 * The logo of ChatGPT or OpenCode, or the letters of any other provider among `all`. Another ChatGPT
 * account has its number.
 */
export function ProviderIcon<M>(
  h: Html.H<M>,
  provider: ShownProvider | undefined,
  all: ReadonlyArray<ShownProvider>,
  className = 'size-[18px]',
) {
  const isAccount = provider?.account != null
  const number = isAccount ? /^chatgpt-(\d+)$/.exec(provider.id)?.[1] : undefined
  const mark = provider === undefined || hasLogo(provider) ? '' : providerMark(provider, all)
  return h.span
    .attrs({ 'aria-hidden': 'true' })
    .class(cn('relative inline-grid shrink-0 place-items-center text-foreground', className))
    .children(
      mark === ''
        ? h.svg
            .attrs({ viewBox: '0 0 24 24' })
            .class('size-full')
            .children(
              h.path.attrs({
                d: isAccount ? CHATGPT : OPENCODE,
                fill: 'currentColor',
                'fill-rule': 'evenodd',
              }),
            )
        : // The letters are sized by the box they are in.
          h.span
            .class('size-full rounded-[30%] bg-current [container-type:inline-size]')
            .children(
              h.span
                .class(
                  cn(
                    'grid h-full place-items-center leading-none font-bold text-card',
                    mark.length > 1 ? 'text-[48cqw]' : 'text-[62cqw]',
                  ),
                )
                .children(mark),
            ),
      number === undefined
        ? null
        : h.span
            .class(
              'absolute -right-1 -bottom-1 rounded-[3px] bg-card px-px text-[9px] leading-none font-semibold',
            )
            .children(number),
    )
}
