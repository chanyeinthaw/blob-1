import { type Html, Markdown, MarkdownParser } from 'effect/ui/html'

import { cn } from '~/lib/utils'

import { DiscordLink, discordIds, type LookUpDiscordLink } from './DiscordLink'

const cache = new Map<string, Markdown.Document>()
const MAX_CACHE = 400

function parseCached(source: string): Markdown.Document {
  const hit = cache.get(source)
  if (hit !== undefined) return hit
  const { document } = MarkdownParser.parseMarkdownLenient(source, { islands: {} })
  if (cache.size >= MAX_CACHE) {
    const first = cache.keys().next().value
    if (first !== undefined) cache.delete(first)
  }
  cache.set(source, document)
  return document
}

export function MarkdownView<M>(h: Html.H<M>, source: string, className?: string) {
  const doc = parseCached(source)
  let links = 0
  return Markdown.view<M, LookUpDiscordLink>(h, doc, {
    views: {
      Link: (lh, link, content) => {
        // Only a bare address becomes a chip: one given its own words keeps them.
        const ids = source.includes(`](${link.url})`) ? undefined : discordIds(link.url)
        if (ids !== undefined) {
          links += 1
          return DiscordLink(lh, { key: `${links}:${link.url}`, props: { url: link.url, ...ids } })
        }
        return lh.a
          .attrs({
            href: link.url,
            target: '_blank',
            rel: 'noopener noreferrer',
          })
          .children(content)
      },
    },
  }).class(cn('chat-markdown', className))
}
