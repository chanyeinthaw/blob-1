/* oxlint-disable eslint/complexity -- Meta rendering mirrors the Rust variant renderer; splitting it would obscure the output mapping. */
import type { Attachment, MemoryMessage, Meta, Missed } from './types.ts'

const whitespaceSource =
  '\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000'
const whitespace = new RegExp(`[${whitespaceSource}]`, 'u')
const trimStart = new RegExp(`^[${whitespaceSource}]+`, 'u')
const trimEnd = new RegExp(`[${whitespaceSource}]+$`, 'u')
const encoder = new TextEncoder()

export const byteLength = (text: string) => encoder.encode(text).length

export const trim = (text: string) => text.replace(trimStart, '').replace(trimEnd, '')

export const flat = (text: string) => {
  let output = ''
  let pending = ''
  for (const character of text) {
    if (whitespace.test(character)) {
      pending += character
    } else {
      output += pending.includes('\n') ? ' ' : pending
      pending = ''
      output += character
    }
  }
  output += pending.includes('\n') ? ' ' : pending
  return output
}

export const clipBytes = (text: string, limit: number) => {
  const bytes = encoder.encode(text)
  if (bytes.length <= limit) return text
  let end = limit
  while (end > 0) {
    const byte = bytes[end]
    if (byte === undefined || (byte & 0xc0) !== 0x80) break
    end -= 1
  }
  return new TextDecoder().decode(bytes.subarray(0, end))
}

export const escape = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

const attribute = (value: string) => escape(value).replaceAll('"', '&quot;')
const timeAttribute = (value: string | undefined) =>
  value === undefined ? '' : ` time="${attribute(value)}"`
const forAttribute = (value: string | null) => (value === null ? '' : ` for="${attribute(value)}"`)
const homeAttribute = (home: boolean) => (home ? ' home="home"' : '')

const renderAttachments = (attachments: ReadonlyArray<Attachment>) =>
  attachments
    .map(attachment => {
      const contentType =
        attachment.content_type === null ? '' : ` type="${attribute(attachment.content_type)}"`
      return `<attachment name="${attribute(attachment.name)}"${contentType} size="${attachment.size}" url="${attribute(attachment.url)}"/>\n`
    })
    .join('')

const renderMissed = (missed: ReadonlyArray<Missed>) => {
  if (missed.length === 0) return ''
  const items = missed
    .map(
      message =>
        `<message author="${attribute(message.author.id)}" author_name="${attribute(message.author.name)}" message="${attribute(message.message)}" date="${attribute(message.date)}"${message.author.bot ? ' bot="true"' : ''}>\n${renderAttachments(message.attachments)}${escape(message.text)}\n</message>\n`,
    )
    .join('')
  return `<missed>\n${items}</missed>\n`
}

const renderMetaAt = (meta: Meta, i: number, body: string, time: string | undefined) => {
  if (meta.type === 'checkin') {
    return `<checkin time="${attribute(meta.time)}"${homeAttribute(meta.home)}>\n${body}\n</checkin>`
  }
  const escapedBody = escape(body)
  switch (meta.type) {
    case 'scheduled':
      return `<scheduled id="${attribute(meta.id)}" due="${attribute(meta.due)} ${attribute(meta.timezone)}"${meta.late === null ? '' : ` late="${attribute(meta.late)}"`}${meta.to === null ? '' : ` to="d${meta.to}"`}${forAttribute(meta.for_message)}${homeAttribute(meta.home)}>\n${escapedBody}\n</scheduled>`
    case 'report':
      return `<report task="${attribute(meta.task)}" status="${meta.status}"${forAttribute(meta.for_message)}>\n${escapedBody}\n</report>`
    case 'reminder':
      return `<reminder task="${attribute(meta.task)}" running="${attribute(meta.running)}" last_activity="${attribute(meta.last_activity)}"${forAttribute(meta.for_message)}>\n${escapedBody}\n</reminder>`
    case 'event':
      if (meta.source === 'job') {
        return `<event source="job" id="${attribute(meta.name)}"${forAttribute(meta.for_message)}${timeAttribute(time)}>\n${escapedBody}\n</event>`
      }
      return `<event source="${attribute(meta.source)}" name="${attribute(meta.name)}"${forAttribute(meta.for_message)}${timeAttribute(time)}>\n${escapedBody}\n</event>`
    case 'message': {
      const quote = meta.quote
        ? `<quote author="${attribute(meta.quote.author.id)}" author_name="${attribute(meta.quote.author.name)}" message="${attribute(meta.quote.message)}"${meta.quote.author.bot ? ' bot="true"' : ''}>\n${renderAttachments(meta.quote.attachments)}${escape(meta.quote.text)}\n</quote>\n`
        : ''
      return `<message messenger="${attribute(meta.messenger)}" reply="m${i}" to="d${meta.to}" author="${attribute(meta.author.id)}" author_name="${attribute(meta.author.name)}" where="${attribute(meta.location)}"${timeAttribute(time)}${meta.earlier === null ? '' : ` earlier="${meta.earlier}"`}${meta.inline ? ' mode="inline"' : ''}${meta.unaddressed ? ' unaddressed="true"' : ''}${meta.author.bot ? ' bot="true"' : ''}>\n${renderMissed(meta.missed)}${quote}${renderAttachments(meta.attachments)}${escapedBody}\n</message>`
    }
  }
}
export const renderInput = (
  meta: Meta | undefined,
  i: number,
  body: string,
  time: string | undefined,
) =>
  meta === undefined
    ? `<message${timeAttribute(time)}>\n${escape(body)}\n</message>`
    : renderMetaAt(meta, i, body, time)

const metaSource = (meta: Meta) => {
  switch (meta.type) {
    case 'checkin':
      return 'checkin'
    case 'scheduled':
      return `scheduled ${meta.id}`
    case 'report':
      return `task ${meta.task}, ${meta.status}`
    case 'reminder':
      return `reminder for task ${meta.task}`
    case 'event':
      return `${meta.source} ${meta.name}`
    case 'message':
      return `${meta.messenger} @${meta.author.name} in ${meta.location}`
  }
}

export const show = (message: MemoryMessage) =>
  message.meta === undefined
    ? `${message.kind}: ${message.text}`
    : `${message.kind} (${metaSource(message.meta)}): ${message.text}`
