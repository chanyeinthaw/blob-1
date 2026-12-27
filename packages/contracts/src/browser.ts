import { Schema } from 'effect'
import { EmptyPayload, OkReply } from './shared.ts'

/** Something that waits for the owner: whether to install the browser, or a page to finish something on. */
export const BrowserAsk = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(['install', 'handoff']),
  title: Schema.String,
  host: Schema.String,
  expiresAt: Schema.Finite,
})
export type BrowserAsk = typeof BrowserAsk.Type

export const BrowserInstall = Schema.Struct({
  stage: Schema.Literals(['', 'downloading', 'unpacking', 'failed']),
  done: Schema.Finite,
  total: Schema.Finite,
  error: Schema.String,
})
export type BrowserInstall = typeof BrowserInstall.Type

export const BrowserAsks = Schema.Struct({
  asks: Schema.Array(BrowserAsk),
  install: BrowserInstall,
  size: Schema.String,
})
export type BrowserAsks = typeof BrowserAsks.Type

export const BrowserStatus = Schema.Struct({
  /** Empty when it is not installed. */
  version: Schema.String,
  size: Schema.String,
  install: BrowserInstall,
  profiles: Schema.Array(Schema.Struct({ name: Schema.String, isRunning: Schema.Boolean })),
})
export type BrowserStatus = typeof BrowserStatus.Type

const ByName = Schema.Struct({ name: Schema.String })

export const browserRequests = {
  'browser.status': { request: EmptyPayload, reply: BrowserStatus },
  'browser.asks': { request: EmptyPayload, reply: BrowserAsks },
  'browser.answer': {
    request: Schema.Struct({ id: Schema.String, yes: Schema.Boolean }),
    reply: OkReply,
  },
  'browser.install': { request: EmptyPayload, reply: OkReply },
  'browser.uninstall': { request: EmptyPayload, reply: OkReply },
  'browser.addProfile': { request: ByName, reply: OkReply },
  'browser.clearProfile': { request: ByName, reply: OkReply },
  'browser.removeProfile': { request: ByName, reply: OkReply },
} as const
