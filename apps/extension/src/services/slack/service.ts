import { Option, Schema } from 'effect'
import type { Known, Reading, Service } from '../../core/service.ts'
import { SlackData, type SlackMessage, type SlackNames } from './data.ts'

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(SlackData))

const nothing: Reading = { people: [], rooms: [], isAllRooms: false, messages: [] }

/** Slack's marks as plain text, except those that name a person or a channel. */
const plain = (text: string) =>
  text
    .replace(/<([^<>]+)>/g, (_whole, inner: string) => {
      const [mark = '', label = ''] = inner.split('|')
      if (mark.startsWith('@') || mark.startsWith('#')) return `<${mark}>`
      if (mark.startsWith('!')) return label === '' ? `@${mark.slice(1).split('^')[0]}` : label
      return label === '' || mark.endsWith(label) ? mark : `${label} (${mark})`
    })
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')

const wordsOf = (message: SlackMessage) =>
  message.text ??
  (message.attachments ?? [])
    .flatMap(block => [block.title, block.text ?? block.fallback])
    .filter(part => part !== undefined)
    .join('\n')

function linkTo(url: string, message: SlackMessage, thread: string | undefined) {
  const query = thread === undefined ? '' : `?thread_ts=${thread}&cid=${message.channel}`
  return `${url}archives/${message.channel}/p${message.ts.replace('.', '')}${query}`
}

function isToMe(message: SlackMessage, thread: string | undefined, known: Known) {
  if (message.channel.startsWith('D')) return true
  const me = known.me?.id
  if (me === undefined) return false
  return (
    (message.text ?? '').includes(`<@${me}`) ||
    (thread !== undefined && message.parent_user_id === me)
  )
}

function readMessage(message: SlackMessage, known: Known): Reading['messages'] {
  const author = message.user ?? message.bot_id
  if (author === undefined) return []
  const thread = message.thread_ts === message.ts ? undefined : message.thread_ts
  return [
    {
      id: message.ts,
      roomId: message.channel,
      thread,
      author: {
        id: author,
        name: known.people.get(author)?.name ?? message.username ?? author,
        bot: message.bot_id !== undefined || undefined,
      },
      text: plain(wordsOf(message)),
      at: new Date(Number(message.ts) * 1000).toISOString(),
      url: linkTo(known.url, message, thread),
      toMe: isToMe(message, thread, known),
      files: (message.files ?? []).map(file => ({
        name: file.name ?? 'file',
        mime: file.mimetype,
        size: file.size,
        url: file.permalink ?? '',
      })),
    },
  ]
}

const readNames = (names: SlackNames): Reading => ({
  account: { name: names.team?.name, url: names.team?.url, me: names.me },
  people: names.people,
  rooms: names.rooms.map(room => ({
    id: room.id,
    gone: room.gone,
    room: { name: room.name, direct: room.person !== undefined, person: room.person },
  })),
  isAllRooms: names.isAllRooms,
  messages: [],
})

export const slack: Service = {
  id: 'slack',
  name: 'Slack',
  pages: ['https://app.slack.com/*'],
  hosts: ['https://*.slack.com/*'],
  open: account => `https://app.slack.com/client${account === undefined ? '' : `/${account}`}`,
  isSignedOut: url =>
    url.hostname.endsWith('slack.com') &&
    /^(\/intl\/[a-z-]+)?\/(workspace-)?(signin|get-started|ssb\/signin)/.test(url.pathname),
  read(data, known) {
    const found = Option.getOrUndefined(decode(data))
    if (found?.names !== undefined) return readNames(found.names)
    if (found?.message === undefined) return nothing
    return { ...nothing, messages: readMessage(found.message, known) }
  },
}
