/**
 * Finds names in whatever Slack's own app receives. Its answers have many shapes that change without notice, so this
 * looks for things that look like a person, a channel or the workspace, wherever they are.
 */
import { Predicate } from 'effect'
import type { SlackData, SlackMessage, SlackNames } from './data.ts'

type Json =
  | null
  | boolean
  | number
  | string
  | ReadonlyArray<Json>
  | { readonly [key: string]: Json }
type Thing = { readonly [key: string]: Json }

type Person = SlackNames['people'][number]
type Room = SlackNames['rooms'][number]

/** An event on Slack's socket. `channel` is an id, or the channel itself. */
export type SlackEvent = Readonly<{ type?: string }> & Thing

const DEPTH = 8

const isThing = (value: Json | undefined): value is Thing =>
  Predicate.isObject(value) && !Array.isArray(value)
const text = (value: Json | undefined) =>
  Predicate.isString(value) && value !== '' ? value : undefined
const matches = (value: Json | undefined, form: RegExp) => {
  const id = text(value)
  return id !== undefined && form.test(id) ? id : undefined
}

function personOf(thing: Thing): Person | undefined {
  const id = matches(thing['id'], /^[UW][A-Z0-9]{5,}$/)
  if (id === undefined) return undefined
  const profile = isThing(thing['profile']) ? thing['profile'] : {}
  const name =
    text(profile['display_name']) ??
    text(profile['real_name']) ??
    text(thing['real_name']) ??
    text(thing['name'])
  return name === undefined ? undefined : { id, name, bot: thing['is_bot'] === true }
}

/** `mpdm-ann--bob--cy-1` is a chat of a few people. */
const GROUP = /^mpdm-(.+?)(-\d+)?$/

function roomOf(thing: Thing): Room | undefined {
  const direct = matches(thing['id'], /^D[A-Z0-9]{5,}$/)
  const person = matches(thing['user'], /^[UW][A-Z0-9]{5,}$/)
  if (direct !== undefined && person !== undefined)
    return { id: direct, name: '', person, gone: false }
  const id = matches(thing['id'], /^[CG][A-Z0-9]{5,}$/)
  const name = text(thing['name'])
  if (id === undefined || name === undefined) return undefined
  // Slack also shows channels that the owner is not in, whose messages it does not get.
  const isOut = thing['is_member'] === false && thing['is_mpim'] !== true
  const group = GROUP.exec(name)?.[1]?.replaceAll('--', ', ')
  return {
    id,
    name: group ?? `#${name}`,
    gone: isOut || thing['is_archived'] === true,
  }
}

/** Collects what `value` holds, down to a depth. */
function collect(
  value: Json,
  depth: number,
  people: Map<string, Person>,
  rooms: Map<string, Room>,
) {
  if (depth === 0) return
  if (isThing(value)) {
    const person = personOf(value)
    if (person !== undefined) people.set(person.id, person)
    const room = roomOf(value)
    if (room !== undefined) rooms.set(room.id, room)
  }
  if (!isThing(value) && !Array.isArray(value)) return
  for (const inner of Object.values(value)) collect(inner, depth - 1, people, rooms)
}

function teamOf(root: Thing) {
  const team = root['team'] ?? root['workspace']
  if (!isThing(team)) return undefined
  const id = matches(team['id'], /^[TE][A-Z0-9]{5,}$/)
  const name = text(team['name'])
  const domain = text(team['domain'])
  if (id === undefined || name === undefined || domain === undefined) return undefined
  return { id, name, url: `https://${domain}.slack.com/` }
}

/** The names in an answer. `isBoot` is the one with which Slack starts, which has all of the owner's channels. */
export function findNames(root: Json, isBoot: boolean) {
  const people = new Map<string, Person>()
  const rooms = new Map<string, Room>()
  collect(root, DEPTH, people, rooms)
  const top = isThing(root) ? root : {}
  const team = teamOf(top)
  const me = isThing(top['self']) ? personOf(top['self']) : undefined
  const names: SlackNames = {
    team: team && { name: team.name, url: team.url },
    me,
    people: [...people.values()],
    rooms: [...rooms.values()],
    isAllRooms: isBoot && rooms.size > 0,
  }
  return { teamId: team?.id, names }
}

/** Messages people wrote, and none of Slack's own notes about joining or renaming. */
const CONVERSATION = new Set(['', 'file_share', 'thread_broadcast', 'bot_message', 'me_message'])

const files = (value: Json | undefined): SlackMessage['files'] =>
  Array.isArray(value)
    ? value.filter(isThing).map(file => ({
        name: text(file['name']),
        mimetype: text(file['mimetype']),
        size: Predicate.isNumber(file['size']) ? file['size'] : undefined,
        permalink: text(file['permalink']),
      }))
    : undefined

const blocks = (value: Json | undefined): SlackMessage['attachments'] =>
  Array.isArray(value)
    ? value.filter(isThing).map(block => ({
        title: text(block['title']),
        text: text(block['text']),
        fallback: text(block['fallback']),
      }))
    : undefined

function messageOf(event: SlackEvent): SlackData | undefined {
  const channel = text(event['channel'])
  const ts = text(event['ts'])
  if (channel === undefined || ts === undefined) return undefined
  if (!CONVERSATION.has(text(event['subtype']) ?? '')) return undefined
  const profile = isThing(event['bot_profile']) ? event['bot_profile'] : {}
  return {
    message: {
      channel,
      ts,
      subtype: text(event['subtype']),
      user: text(event['user']),
      bot_id: text(event['bot_id']),
      username: text(event['username']) ?? text(profile['name']),
      text: text(event['text']),
      thread_ts: text(event['thread_ts']),
      parent_user_id: text(event['parent_user_id']),
      files: files(event['files']),
      attachments: blocks(event['attachments']),
    },
  }
}

const onlyRooms = (rooms: ReadonlyArray<Room>): SlackData => ({
  names: { team: undefined, me: undefined, people: [], rooms, isAllRooms: false },
})

/** What an event on the socket says, if it matters. */
export function ofEvent(event: SlackEvent): SlackData | undefined {
  const type = event.type ?? ''
  if (type === 'message') return messageOf(event)
  if (type === 'user_change' || type === 'team_join')
    return { names: findNames(event, false).names }
  if (/^(channel|group|mpim)_(left|archive|deleted|close)$/.test(type)) {
    const id = text(event['channel'])
    return id === undefined ? undefined : onlyRooms([{ id, name: '', gone: true }])
  }
  if (/^(channel|group|mpim)_(joined|rename|open)$|^im_created$/.test(type)) {
    const inner = isThing(event['channel']) ? event['channel'] : {}
    const room = roomOf({ user: event['user'] ?? null, ...inner, is_member: true })
    return room === undefined ? undefined : onlyRooms([room])
  }
  return undefined
}
