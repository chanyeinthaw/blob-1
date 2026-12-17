import type { DiscordCache } from './cache.ts'

const pattern = /<(@!?|#)(\d+)>/g

export const mentionNames =
  (cache: DiscordCache, keepIds: boolean, self?: { readonly id: string; readonly name: string }) =>
  (text: string) =>
    text.replace(pattern, (raw, kind: string, id: string) => {
      const name =
        kind === '#'
          ? cache.getChannel(id)?.name
          : id === self?.id
            ? self.name
            : cache.resolveUserLabel(id)
      if (!name) return raw
      const label = (kind === '#' ? '#' : '@') + name
      return keepIds ? `${label} ${raw}` : label
    })
