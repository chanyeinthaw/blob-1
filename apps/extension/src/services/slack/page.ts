/** Runs in Slack. It hears Slack's socket, and picks names out of the answers Slack gets. No token leaves it. */
import { tell, watchResponses, watchSockets } from '../../core/page.ts'
import type { SlackData } from './data.ts'
import { findNames, ofEvent, type SlackEvent } from './names.ts'

const service = 'slack'
/** Slack's socket hears something every few seconds. */
const ALIVE_EVERY = 15_000

/** The workspace that the page shows. */
const shownTeam = () => /^\/client\/([TE][A-Z0-9]+)/.exec(window.location.pathname)?.[1]

const pass = (account: string, data: SlackData) =>
  tell({ service, account, kind: 'data', data: JSON.stringify(data) })

watchSockets(url => {
  if (!/^wss-[a-z-]+\.slack\.com$/.test(url.hostname)) return undefined
  const account = /^([TE][A-Z0-9]+)/.exec(url.searchParams.get('gateway_server') ?? '')?.[1]
  let toldAt = 0
  const team = () => account ?? shownTeam()
  return {
    message(text) {
      const id = team()
      if (id === undefined) return
      if (Date.now() - toldAt > ALIVE_EVERY) {
        toldAt = Date.now()
        tell({ service, account: id, kind: 'alive' })
      }
      const event: SlackEvent = JSON.parse(text)
      const data = ofEvent(event)
      if (data !== undefined) pass(id, data)
    },
    close() {
      const id = team()
      if (id !== undefined) tell({ service, account: id, kind: 'closed' })
    },
  }
})

const isApi = (url: URL) =>
  (url.hostname.endsWith('.slack.com') && url.pathname.startsWith('/api/')) ||
  (url.hostname === 'edgeapi.slack.com' && url.pathname.startsWith('/cache/'))

watchResponses(isApi, (url, text) => {
  const found = findNames(JSON.parse(text), /\/client\.(userBoot|boot)$/.test(url.pathname))
  const routed = url.searchParams.get('slack_route')
  const id =
    found.teamId ??
    /^\/cache\/([TE][A-Z0-9]+)/.exec(url.pathname)?.[1] ??
    /^([TE][A-Z0-9]+)/.exec(routed ?? '')?.[1] ??
    shownTeam()
  const { names } = found
  const isEmpty = names.team === undefined && names.people.length === 0 && names.rooms.length === 0
  if (id !== undefined && !isEmpty) pass(id, { names })
})
