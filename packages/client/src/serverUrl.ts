import type { BlobDesktopBridge } from '@blob-1/contracts'

declare global {
  interface Window {
    readonly blobDesktop?: BlobDesktopBridge
  }
}

export function getDesktopBridge(): BlobDesktopBridge | null {
  if (!('window' in globalThis)) return null
  return window.blobDesktop ?? null
}

export function serverUrl(path: string): string {
  const base = getDesktopBridge()?.getServerUrlSync()
  if (!base) return path
  return `${base}${path}`
}

export function wsServerUrl(path: string): string {
  const base = getDesktopBridge()?.getServerUrlSync()
  if (base) {
    const parsed = new URL(base)
    const protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:'
    return `${protocol}//${parsed.host}${path}`
  }
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${protocol}//${location.host}${path}`
}
