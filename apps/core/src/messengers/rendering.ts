import type { Attachment, ChannelInfo, Fetched, Person } from '@blob-1/plugin-protocol'

import { TOOL_OUTPUT_LIMIT } from '../memory/Memory.ts'

const escape = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

const attribute = (value: string) => escape(value).replaceAll('"', '&quot;')

const renderAttachments = (attachments: ReadonlyArray<Attachment>) =>
  attachments
    .map(attachment => {
      const contentType =
        attachment.contentType === null ? '' : ` type="${attribute(attachment.contentType)}"`
      return `<attachment name="${attribute(attachment.name)}"${contentType} size="${attachment.size}" url="${attribute(attachment.url)}"/>\n`
    })
    .join('')

const element = (message: Fetched) =>
  `<message author="${attribute(message.author.id)}" author_name="${attribute(message.author.name)}" message="${attribute(message.message)}" date="${attribute(message.date)}"${message.author.bot ? ' bot="true"' : ''}>\n${renderAttachments(message.attachments)}${escape(message.text)}\n</message>`

const characterCount = (text: string) => [...text].length

const fit = (messages: ReadonlyArray<Fetched>) => {
  const kept: Array<readonly [Fetched, string]> = []
  let size = 0
  for (const message of messages) {
    const line = element(message)
    size += characterCount(line) + 1
    if (size + 100 > TOOL_OUTPUT_LIMIT) break
    kept.push([message, line])
  }
  return kept
}

export const renderHistory = (messages: ReadonlyArray<Fetched>) => {
  if (messages.length === 0) return 'no messages'
  const kept = fit(messages.toReversed()).toReversed()
  const lines = kept.map(([, line]) => line)
  const older = messages.length - kept.length
  const first = kept[0]
  if (older === 0) return lines.join('\n')
  if (first === undefined) {
    return `[${older} messages not shown: the newest is too large to show; page with before="${messages[messages.length - 1]?.message ?? ''}"]`
  }
  return `[${older} older messages not shown; page with before="${first[0].message}"]\n${lines.join('\n')}`
}

export const renderSearch = (messages: ReadonlyArray<Fetched>) => {
  if (messages.length === 0) return 'no messages'
  const kept = fit(messages)
  const lines = kept.map(([, line]) => line)
  const more = messages.length - kept.length
  return more === 0 ? lines.join('\n') : `${lines.join('\n')}\n[${more} more matches not shown]`
}

export const renderChannels = (channels: ReadonlyArray<ChannelInfo>) => {
  if (channels.length === 0) return 'no channels found'
  return channels
    .map(
      channel =>
        `[${channel.server}] #${channel.name} (${channel.thread ? 'thread' : 'channel'}) id=${channel.id} url=${channel.url}`,
    )
    .join('\n')
}

export const renderParticipants = (people: ReadonlyArray<Person>) => {
  if (people.length === 0) return 'no people'
  return people
    .map(person => `${escape(person.name)} (${escape(person.id)})${person.bot ? ' [bot]' : ''}`)
    .join('\n')
}
