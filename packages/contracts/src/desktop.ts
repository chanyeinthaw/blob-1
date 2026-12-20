import type { PresenceState } from './chat.ts'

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
}
