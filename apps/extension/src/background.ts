import { Deferred, Effect, Option, Queue, Schema } from 'effect'
import { PageEvent, PopupAsk, type View } from './core/frames.ts'
import { type Input, runHub } from './core/hub.ts'
import { Store } from './core/store.ts'
import { services } from './services/index.ts'

const decodePage = Schema.decodeUnknownOption(PageEvent)
const decodeAsk = Schema.decodeUnknownOption(PopupAsk)

const inputs = Effect.runSync(Queue.unbounded<Input>())

// Chrome only wakes the background for listeners that are there at once.
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const event = Option.getOrUndefined(decodePage(message))
  if (event !== undefined) {
    Queue.offerUnsafe(inputs, { kind: 'page', event, tab: sender.tab?.id })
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

// An alarm wakes a background that Chrome ended, and the shorter ticks are for while it runs.
void chrome.alarms.create('tick', { periodInMinutes: 0.5 })
chrome.alarms.onAlarm.addListener(() => Queue.offerUnsafe(inputs, { kind: 'tick' }))
setInterval(() => Queue.offerUnsafe(inputs, { kind: 'tick' }), 5000)

void Effect.runFork(runHub(services, inputs).pipe(Effect.provide(Store.layer)))
