import { Schema } from 'effect'
import type { PresenceState } from './chat.ts'

export const DESKTOP_BRIDGE_VERSION = 1
export const WEB_PROTOCOL_VERSION = 1
export const WEB_BUNDLE_MANIFEST_FILE = 'web-bundle.json'

export const WebBundleFile = Schema.Struct({
  path: Schema.String,
  sha256: Schema.String,
})
export type WebBundleFile = typeof WebBundleFile.Type

export const WebBundleManifest = Schema.Struct({
  version: Schema.String,
  hash: Schema.String,
  protocolVersion: Schema.Int,
  minBridgeVersion: Schema.Int,
  files: Schema.Array(WebBundleFile),
})
export type WebBundleManifest = typeof WebBundleManifest.Type

export const DesktopWebUpdateState = Schema.Union([
  Schema.Struct({
    status: Schema.Literal('idle'),
  }),
  Schema.Struct({
    status: Schema.Literal('available'),
    version: Schema.String,
    hash: Schema.String,
  }),
  Schema.Struct({
    status: Schema.Literal('updating'),
    version: Schema.String,
  }),
  Schema.Struct({
    status: Schema.Literal('desktop-required'),
    version: Schema.String,
    minBridgeVersion: Schema.Int,
  }),
  Schema.Struct({
    status: Schema.Literal('error'),
    message: Schema.String,
  }),
])
export type DesktopWebUpdateState = typeof DesktopWebUpdateState.Type

export type DesktopConnectResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly error: string }

export interface DesktopNotificationInput {
  readonly title: string
  readonly body: string
  readonly url: string
  readonly tag: string
}

export interface BlobDesktopBridge {
  readonly getServerUrlSync: () => string | null
  readonly connectServer: (url: string) => Promise<DesktopConnectResult>
  readonly saveToken: (token: string | null) => Promise<void>
  readonly onSwitchServer: (listener: () => void) => () => void
  readonly getPresence: () => Promise<PresenceState>
  readonly onPresenceChange: (listener: (state: PresenceState) => void) => () => void
  readonly showNotification: (input: DesktopNotificationInput) => Promise<void>
  readonly setUnreadCount: (count: number) => Promise<void>
  readonly onNavigate: (listener: (url: string) => void) => () => void
  readonly getWebUpdateState: () => Promise<DesktopWebUpdateState>
  readonly onWebUpdateState: (listener: (state: DesktopWebUpdateState) => void) => () => void
  readonly checkWebUpdate: () => Promise<void>
  readonly applyWebUpdate: () => Promise<void>
}
