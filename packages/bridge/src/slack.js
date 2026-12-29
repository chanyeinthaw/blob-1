// Runs in Slack's own page before Slack's scripts, in the browser on the server and in the owner's own, where
// `apps/extension` puts it. It hears Slack's socket and reads names out of the answers Slack gets, and tells
// `wire.blood` of them with `blobTell`. It keeps small, so that Slack runs as it does for anyone, and never
// passes on the sign-in token.
if (window.top === window && /(^|\.)slack\.com$/.test(location.hostname)) {
  const send = window.blobTell
  delete window.blobTell
  const tell = frame => send(JSON.stringify(frame))

  /** Slack's socket hears something every few seconds. */
  const ALIVE_EVERY = 15_000
  /** How long a page may take to become Slack's client, before it counts as signed out. */
  const CLIENT_WITHIN = 20_000
  const PEOPLE_AT_ONCE = 500
  /** How deep names are looked for in an answer. */
  const DEPTH = 8

  const isThing = value => typeof value === 'object' && value !== null && !Array.isArray(value)
  const text = value => (typeof value === 'string' && value !== '' ? value : undefined)
  const list = value => (Array.isArray(value) ? value.filter(isThing) : [])
  const matches = (value, form) => (form.test(text(value) ?? '') ? value : undefined)

  const PERSON = /^[UW][A-Z0-9]{5,}$/
  const DIRECT = /^D[A-Z0-9]{5,}$/
  const CHANNEL = /^[CG][A-Z0-9]{5,}$/
  const TEAM = /^[TE][A-Z0-9]{5,}$/
  /** `mpdm-ann--bob--cy-1` is a chat of a few people. */
  const GROUP = /^mpdm-(.+?)(-\d+)?$/

  // ---- Names ----

  /** What is known of each workspace, so that only news is told. */
  const known = new Map()
  const of = id => {
    if (!known.has(id))
      known.set(id, { name: '', url: '', me: undefined, people: new Map(), rooms: new Map() })
    return known.get(id)
  }

  function personOf(thing) {
    const id = matches(thing.id, PERSON)
    const profile = isThing(thing.profile) ? thing.profile : {}
    const name =
      text(profile.display_name) ??
      text(profile.real_name) ??
      text(thing.real_name) ??
      text(thing.name)
    return id && name ? { id, name, bot: thing.is_bot === true } : undefined
  }

  /** `person` is whom a direct chat is with, whose name it then shows. */
  function roomOf(thing) {
    const direct = matches(thing.id, DIRECT)
    const person = matches(thing.user, PERSON)
    if (direct && person) return { id: direct, name: '', person, gone: false }
    const id = matches(thing.id, CHANNEL)
    const name = text(thing.name)
    if (!id || !name) return undefined
    // Slack also shows channels that the owner is not in, whose messages it does not get.
    const isOut = thing.is_member === false && thing.is_mpim !== true
    return {
      id,
      name: GROUP.exec(name)?.[1].replaceAll('--', ', ') ?? `#${name}`,
      gone: isOut || thing.is_archived === true,
    }
  }

  /** Slack's answers have many shapes that change without notice, so this takes whatever looks like a name. */
  function collect(value, depth, people, rooms) {
    if (depth === 0) return
    if (isThing(value)) {
      const person = personOf(value)
      if (person) people.set(person.id, person)
      const room = roomOf(value)
      if (room) rooms.set(room.id, room)
    }
    if (isThing(value) || Array.isArray(value))
      for (const inner of Object.values(value)) collect(inner, depth - 1, people, rooms)
  }

  const shown = (team, id) => {
    const room = team.rooms.get(id)
    if (!room) return { id, name: id, direct: DIRECT.test(id) }
    if (!room.person) return { id, name: room.name, direct: false }
    return { id, name: team.people.get(room.person)?.name ?? 'Direct message', direct: true }
  }

  function learnPeople(account, people) {
    const team = of(account)
    const news = [...people].filter(person => {
      const old = team.people.get(person.id)
      return old?.name !== person.name || old.bot !== person.bot
    })
    for (const person of news) team.people.set(person.id, person)
    for (let at = 0; at < news.length; at += PEOPLE_AT_ONCE)
      tell({ type: 'people', account, people: news.slice(at, at + PEOPLE_AT_ONCE) })
  }

  function learnRooms(account, rooms, isAll) {
    const team = of(account)
    if (isAll) team.rooms.clear()
    for (const { gone, ...room } of rooms) {
      const old = team.rooms.get(room.id)
      if (gone ? !old : old?.name === room.name && old.person === room.person) continue
      const before = shown(team, room.id)
      if (gone) team.rooms.delete(room.id)
      else team.rooms.set(room.id, room)
      if (!isAll) tell({ type: 'room', account, room: gone ? before : shown(team, room.id), gone })
    }
    if (isAll)
      tell({ type: 'rooms', account, rooms: [...team.rooms.keys()].map(id => shown(team, id)) })
  }

  function learnTeam(account, found) {
    const team = of(account)
    const next = {
      name: found.name ?? team.name,
      url: found.url ?? team.url,
      me: found.me ?? team.me,
    }
    if (next.name === team.name && next.url === team.url && next.me?.name === team.me?.name) return
    Object.assign(team, next)
    if (team.name && team.me)
      tell({ type: 'account', account, name: team.name, url: team.url, me: team.me })
  }

  /** The workspace that the page shows. */
  const shownTeam = () => /^\/client\/([TE][A-Z0-9]+)/.exec(location.pathname)?.[1]

  function readAnswer(url, body) {
    const people = new Map()
    const rooms = new Map()
    collect(body, DEPTH, people, rooms)
    const team = isThing(body.team) ? body.team : isThing(body.workspace) ? body.workspace : {}
    const id = matches(team.id, TEAM)
    const account =
      id ??
      /^\/cache\/([TE][A-Z0-9]+)/.exec(url.pathname)?.[1] ??
      /^([TE][A-Z0-9]+)/.exec(url.searchParams.get('slack_route') ?? '')?.[1] ??
      shownTeam()
    if (!account) return
    const domain = text(team.domain)
    learnPeople(account, people.values())
    learnTeam(account, {
      name: id && text(team.name),
      url: id && domain && `https://${domain}.slack.com/`,
      me: isThing(body.self) ? personOf(body.self) : undefined,
    })
    // The answer with which Slack starts has all of the owner's channels.
    const isBoot = /\/client\.(userBoot|boot)$/.test(url.pathname)
    learnRooms(account, rooms.values(), isBoot && rooms.size > 0)
  }

  // ---- Messages ----

  /** Slack's marks as plain text, except those that name a person or a channel. */
  const plain = marked =>
    marked
      .replace(/<([^<>]+)>/g, (_whole, inner) => {
        const [mark, label = ''] = inner.split('|')
        if (mark.startsWith('@') || mark.startsWith('#')) return `<${mark}>`
        if (mark.startsWith('!')) return label === '' ? `@${mark.slice(1).split('^')[0]}` : label
        return label === '' || mark.endsWith(label) ? mark : `${label} (${mark})`
      })
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&amp;', '&')

  /** Messages people wrote, and none of Slack's own notes about joining or renaming. */
  const CONVERSATION = ['', 'file_share', 'thread_broadcast', 'bot_message', 'me_message']

  function readMessage(account, event) {
    const channel = text(event.channel)
    const ts = text(event.ts)
    const author = text(event.user) ?? text(event.bot_id)
    if (!channel || !ts || !author || !CONVERSATION.includes(event.subtype ?? '')) return
    const team = of(account)
    const thread = event.thread_ts === ts ? undefined : text(event.thread_ts)
    const words =
      text(event.text) ??
      list(event.attachments)
        .flatMap(block => [text(block.title), text(block.text) ?? text(block.fallback)])
        .filter(Boolean)
        .join('\n')
    const name =
      team.people.get(author)?.name ??
      text(event.username) ??
      text(event.bot_profile?.name) ??
      author
    const room = shown(team, channel)
    // A direct chat that just began is named after who writes.
    if (!team.rooms.has(channel) && room.direct)
      room.name = author === team.me?.id ? 'Direct message' : name
    const me = team.me?.id
    const isToMe =
      room.direct ||
      (me !== undefined &&
        ((event.text ?? '').includes(`<@${me}`) || (thread && event.parent_user_id === me)))
    const inThread = thread ? `?thread_ts=${thread}&cid=${channel}` : ''
    tell({
      type: 'message',
      account,
      message: {
        id: ts,
        room,
        thread,
        author: { id: author, name, bot: event.bot_id !== undefined },
        text: plain(words),
        at: new Date(Number(ts) * 1000).toISOString(),
        url: `${team.url}archives/${channel}/p${ts.replace('.', '')}${inThread}`,
        toMe: Boolean(isToMe),
        files: list(event.files).map(file => ({
          name: text(file.name) ?? 'file',
          mime: text(file.mimetype),
          size: file.size,
          url: text(file.permalink) ?? '',
        })),
      },
    })
  }

  function readEvent(account, event) {
    const type = text(event.type) ?? ''
    if (type === 'message') return readMessage(account, event)
    if (type === 'user_change' || type === 'team_join') {
      const person = isThing(event.user) ? personOf(event.user) : undefined
      return person && learnPeople(account, [person])
    }
    if (/^(channel|group|mpim)_(left|archive|deleted|close)$/.test(type)) {
      const id = text(event.channel)
      return id && learnRooms(account, [{ id, name: '', gone: true }], false)
    }
    if (/^(channel|group|mpim)_(joined|rename|open)$|^im_created$/.test(type)) {
      const inner = isThing(event.channel) ? event.channel : {}
      const room = roomOf({ user: event.user, ...inner, is_member: true })
      return room && learnRooms(account, [room], false)
    }
  }

  // ---- What the page hears ----

  /** When each workspace was last said to be alive. */
  const toldAt = new Map()

  const NativeSocket = window.WebSocket
  window.WebSocket = class WebSocket extends NativeSocket {
    constructor(address, protocols) {
      super(address, protocols)
      const url = new URL(this.url)
      if (!/^wss-[a-z-]+\.slack\.com$/.test(url.hostname)) return
      const account = /^([TE][A-Z0-9]+)/.exec(url.searchParams.get('gateway_server') ?? '')?.[1]
      this.addEventListener('message', ({ data }) => {
        const id = account ?? shownTeam()
        if (!id || typeof data !== 'string') return
        readEvent(id, JSON.parse(data))
        if (Date.now() - (toldAt.get(id) ?? 0) < ALIVE_EVERY) return
        toldAt.set(id, Date.now())
        // Signing in ends with this, and the page with it.
        tellWorkspaces()
        tell({ type: 'alive', account: id })
      })
    }
  }

  const isWanted = url =>
    (url.hostname.endsWith('.slack.com') && url.pathname.startsWith('/api/')) ||
    (url.hostname === 'edgeapi.slack.com' && url.pathname.startsWith('/cache/'))

  const nativeFetch = window.fetch
  window.fetch = async (...args) => {
    const response = await nativeFetch(...args)
    if (response.url !== '' && isWanted(new URL(response.url)))
      response
        .clone()
        .json()
        .then(body => readAnswer(new URL(response.url), body))
        // The page gave up on it, or it is no JSON.
        .catch(() => undefined)
    return response
  }

  const NativeRequest = window.XMLHttpRequest
  window.XMLHttpRequest = class XMLHttpRequest extends NativeRequest {
    constructor() {
      super()
      this.addEventListener('load', () => {
        if (this.responseURL === '' || !isWanted(new URL(this.responseURL))) return
        if (this.responseType !== '' && this.responseType !== 'text') return
        try {
          readAnswer(new URL(this.responseURL), JSON.parse(this.responseText))
        } catch {
          // It is no JSON.
        }
      })
    }
  }

  // ---- Who is signed in ----

  /** The workspaces that this browser is signed in to, as Slack notes them for itself. */
  let told = ''
  const tellWorkspaces = () => {
    let config
    try {
      config = JSON.parse(localStorage.getItem('localConfig_v2') ?? '{}')
    } catch {
      return
    }
    // Slack keeps the tokens there too, so only these are taken.
    const all = Object.values(isThing(config.teams) ? config.teams : {}).flatMap(team =>
      matches(team?.id, TEAM) && text(team.name)
        ? [{ id: team.id, name: team.name, url: text(team.url) ?? '' }]
        : [],
    )
    const next = JSON.stringify(all)
    if (all.length > 0 && next !== told) tell({ type: 'found', found: all })
    told = next
  }
  if (location.hostname === 'app.slack.com') setInterval(tellWorkspaces, 2000)

  const isClient = () => location.hostname === 'app.slack.com' && shownTeam() !== undefined
  let isOut = false
  const tellOut = () => {
    isOut = true
    tell({ type: 'signed-out' })
  }
  if (/^(\/intl\/[a-z-]+)?\/(workspace-)?(signin|get-started|ssb\/signin)/.test(location.pathname))
    tellOut()
  else setTimeout(() => isClient() || tellOut(), CLIENT_WITHIN)

  // Somebody new listens, who knows nothing of what was said before.
  window.addEventListener('blob-retell', () => {
    told = ''
    toldAt.clear()
    tellWorkspaces()
    if (isOut) tell({ type: 'signed-out' })
    for (const [account, team] of known) {
      if (!team.name || !team.me) continue
      tell({ type: 'account', account, name: team.name, url: team.url, me: team.me })
      const people = [...team.people.values()]
      for (let at = 0; at < people.length; at += PEOPLE_AT_ONCE)
        tell({ type: 'people', account, people: people.slice(at, at + PEOPLE_AT_ONCE) })
      tell({ type: 'rooms', account, rooms: [...team.rooms.keys()].map(id => shown(team, id)) })
    }
  })
}
