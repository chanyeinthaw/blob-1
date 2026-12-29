import type {
  AccountStatus,
  BridgeMessage,
  BridgePerson,
  BridgeRoom,
} from '@blob-1/contracts/bridge'
import type { Known, Reading, Room, Service } from './service.ts'
import type { Account } from './store.ts'

/** A socket is heard at least this often while it lives. */
const ALIVE_FOR = 60_000

/** An account as the hub holds it. */
export type Held = {
  readonly id: string
  readonly service: string
  name: string
  url: string
  me: BridgePerson | undefined
  readonly people: Map<string, BridgePerson>
  readonly rooms: Map<string, Room>
  aliveAt: number
  lastAt: number
}

/** What Blob-1 has not heard of yet. */
export type News = {
  people: Array<BridgePerson>
  rooms: Array<{ room: BridgeRoom; gone: boolean }>
  isAllRooms: boolean
  isRenamed: boolean
  messages: Array<BridgeMessage>
}

export const hold = (account: Account): Held => ({
  ...account,
  me: account.me,
  people: new Map(account.people.map(person => [person.id, person])),
  rooms: new Map(account.rooms),
})

export const keep = (held: Held): Account => ({
  ...held,
  people: [...held.people.values()],
  rooms: [...held.rooms],
})

export const create = (service: string, account: string): Held => ({
  id: `${service}:${account}`,
  service,
  name: '',
  url: '',
  me: undefined,
  people: new Map(),
  rooms: new Map(),
  aliveAt: 0,
  lastAt: 0,
})

/** Whether enough is known of it to show it. */
export const isReady = (held: Held) => held.name !== '' && held.me !== undefined

/** A room by its name. A direct one is named after whom it is with, as far as they are known. */
export function shownRoom(held: Known, id: string): BridgeRoom {
  const room = held.rooms.get(id)
  if (room === undefined) return { id, name: id, direct: false }
  if (!room.direct) return { id, name: room.name, direct: false }
  const person = held.people.get(room.person ?? '')
  return { id, name: person?.name ?? 'Direct message', direct: true }
}

const isSame = (a: BridgePerson | undefined, b: BridgePerson) =>
  a?.name === b.name && a.bot === b.bot

function learnRooms(held: Held, reading: Reading, news: News) {
  if (reading.isAllRooms) {
    news.isAllRooms = true
    held.rooms.clear()
  }
  for (const { id, room, gone } of reading.rooms) {
    const old = held.rooms.get(id)
    if (gone) {
      if (!held.rooms.delete(id)) continue
      news.rooms.push({ room: { id, name: old?.name ?? id, direct: old?.direct ?? false }, gone })
      continue
    }
    if (old?.name === room.name && old.person === room.person) continue
    held.rooms.set(id, room)
    news.rooms.push({ room: shownRoom(held, id), gone })
  }
}

/** Takes in what a page said, and returns what is new. */
export function learn(held: Held, reading: Reading): News {
  const news: News = { people: [], rooms: [], isAllRooms: false, isRenamed: false, messages: [] }
  for (const person of reading.people) {
    if (isSame(held.people.get(person.id), person)) continue
    held.people.set(person.id, person)
    news.people.push(person)
  }
  const { name = held.name, url = held.url, me = held.me } = reading.account ?? {}
  news.isRenamed =
    name !== held.name || url !== held.url || (me !== undefined && !isSame(held.me, me))
  Object.assign(held, { name, url, me })
  learnRooms(held, reading, news)
  for (const { roomId, ...message } of reading.messages) {
    news.messages.push({ ...message, room: roomOf(held, roomId, message.author) })
  }
  return news
}

/** The room of a message. A direct chat that just began is named after who writes. */
function roomOf(held: Held, id: string, author: BridgePerson): BridgeRoom {
  if (held.rooms.has(id) || !id.startsWith('D')) return shownRoom(held, id)
  const isMine = author.id === held.me?.id
  return { id, name: isMine ? 'Direct message' : author.name, direct: true }
}

/** How an account does, by its page and the addresses of the open tabs. */
export function statusOf(
  held: Held,
  service: Service,
  tabs: ReadonlyArray<URL>,
  now: number,
): AccountStatus {
  const isOpen = tabs.some(tab =>
    service.pages.some(page => tab.href.startsWith(page.slice(0, -1))),
  )
  if (!isOpen) return tabs.some(service.isSignedOut) ? 'signed-out' : 'no-tab'
  return now - held.aliveAt < ALIVE_FOR ? 'live' : 'silent'
}
