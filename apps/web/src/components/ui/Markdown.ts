import { type Html, Markdown, MarkdownParser } from 'effect/ui/html'

import { cn } from '~/lib/utils'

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
  return Markdown.view(h, doc, {
    views: {
      Link: (lh, link, content) =>
        lh.a
          .attrs({
            href: link.url,
            target: '_blank',
            rel: 'noopener noreferrer',
          })
          .children(content),
    },
  }).class(cn('chat-markdown', className))
}
