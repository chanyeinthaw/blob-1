import type {
  BlobDesktopBridge,
  DesktopConnectResult,
  DesktopNotificationInput,
  DesktopWebUpdateState,
  PresenceState,
} from '@blob-1/contracts'
import { contextBridge, ipcRenderer } from 'electron'

import {
  DESKTOP_APPLY_WEB_UPDATE,
  DESKTOP_CHECK_WEB_UPDATE,
  DESKTOP_CONNECT_SERVER,
  DESKTOP_GET_PRESENCE,
  DESKTOP_GET_SERVER_URL_SYNC,
  DESKTOP_GET_WEB_UPDATE_STATE,
  DESKTOP_NAVIGATE,
  DESKTOP_PRESENCE_CHANGED,
  DESKTOP_SAVE_TOKEN,
  DESKTOP_SET_UNREAD_COUNT,
  DESKTOP_SHOW_NOTIFICATION,
  DESKTOP_SWITCH_SERVER,
  DESKTOP_WEB_UPDATE_STATE,
} from './ipc/channels.ts'

const bridge: BlobDesktopBridge = {
  getServerUrlSync: (): string | null => ipcRenderer.sendSync(DESKTOP_GET_SERVER_URL_SYNC),
  connectServer: (url: string): Promise<DesktopConnectResult> =>
    ipcRenderer.invoke(DESKTOP_CONNECT_SERVER, url),
  saveToken: (token: string | null): Promise<void> => ipcRenderer.invoke(DESKTOP_SAVE_TOKEN, token),
  onSwitchServer: (listener: () => void) => {
    const wrapped = () => listener()
    ipcRenderer.on(DESKTOP_SWITCH_SERVER, wrapped)
    return () => {
      ipcRenderer.removeListener(DESKTOP_SWITCH_SERVER, wrapped)
    }
  },
  getPresence: (): Promise<PresenceState> => ipcRenderer.invoke(DESKTOP_GET_PRESENCE),
  onPresenceChange: (listener: (state: PresenceState) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, state: PresenceState) => listener(state)
    ipcRenderer.on(DESKTOP_PRESENCE_CHANGED, wrapped)
    return () => {
      ipcRenderer.removeListener(DESKTOP_PRESENCE_CHANGED, wrapped)
    }
  },
  showNotification: (input: DesktopNotificationInput): Promise<void> =>
    ipcRenderer.invoke(DESKTOP_SHOW_NOTIFICATION, input),
  setUnreadCount: (count: number): Promise<void> =>
    ipcRenderer.invoke(DESKTOP_SET_UNREAD_COUNT, count),
  onNavigate: (listener: (url: string) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, url: string) => listener(url)
    ipcRenderer.on(DESKTOP_NAVIGATE, wrapped)
    return () => {
      ipcRenderer.removeListener(DESKTOP_NAVIGATE, wrapped)
    }
  },
  getWebUpdateState: (): Promise<DesktopWebUpdateState> =>
    ipcRenderer.invoke(DESKTOP_GET_WEB_UPDATE_STATE),
  onWebUpdateState: (listener: (state: DesktopWebUpdateState) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, state: DesktopWebUpdateState) =>
      listener(state)
    ipcRenderer.on(DESKTOP_WEB_UPDATE_STATE, wrapped)
    return () => {
      ipcRenderer.removeListener(DESKTOP_WEB_UPDATE_STATE, wrapped)
    }
  },
  checkWebUpdate: (): Promise<void> => ipcRenderer.invoke(DESKTOP_CHECK_WEB_UPDATE),
  applyWebUpdate: (): Promise<void> => ipcRenderer.invoke(DESKTOP_APPLY_WEB_UPDATE),
}

contextBridge.exposeInMainWorld('blobDesktop', bridge)
