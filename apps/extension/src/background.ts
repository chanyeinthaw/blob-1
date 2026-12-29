import { Deferred, Effect, Option, Queue, Schema } from 'effect'
import { type Input, runHub, SLACK } from './hub.ts'
import { Store } from './store.ts'
import { PageSaid, PopupAsk, type View } from './wire.ts'

const decodePage = Schema.decodeUnknownOption(PageSaid)
const decodeAsk = Schema.decodeUnknownOption(PopupAsk)

const inputs = Effect.runSync(Queue.unbounded<Input>())

// Chrome only wakes the background for listeners that are there at once.
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const said = Option.getOrUndefined(decodePage(message))
  if (said !== undefined) {
    Queue.offerUnsafe(inputs, { kind: 'page', text: said.text, tab: sender.tab?.id })
    return false
  }
  const ask = Option.getOrUndefined(decodeAsk(message))
  // Pages may only tell of themselves.
  const isOurs = sender.url?.startsWith(chrome.runtime.getURL('')) === true
  if (ask === undefined || !isOurs) return false
  const answer = Deferred.makeUnsafe<View>()
  Queue.offerUnsafe(inputs, { kind: 'popup', ask, answer })
  void Effect.runPromise(Deferred.await(answer)).then(respond)
  return true
})

// Blob-1 hears soon of a tab that opened or closed.
const isSlack = (url: string | undefined) => url?.startsWith(SLACK) === true
chrome.tabs.onUpdated.addListener((_id, change) => {
  if (isSlack(change.url)) Queue.offerUnsafe(inputs, { kind: 'tabs' })
})
chrome.tabs.onRemoved.addListener(() => Queue.offerUnsafe(inputs, { kind: 'tabs' }))

// An alarm wakes a background that Chrome ended, and the shorter ticks are for while it runs.
void chrome.alarms.create('tick', { periodInMinutes: 0.5 })
chrome.alarms.onAlarm.addListener(() => Queue.offerUnsafe(inputs, { kind: 'tick' }))
setInterval(() => Queue.offerUnsafe(inputs, { kind: 'tick' }), 5000)

void Effect.runFork(runHub(inputs).pipe(Effect.provide(Store.layer)))
