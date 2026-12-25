const PREF_KEY = 'blob-1:open-in-iphone-app'

export function isIphone(): boolean {
  return /iPhone|iPod/.test(navigator.userAgent)
}

export function opensAlertsInIphoneApp(): boolean {
  return isIphone() && localStorage.getItem(PREF_KEY) === 'on'
}

export function setOpensAlertsInIphoneApp(enabled: boolean) {
  localStorage.setItem(PREF_KEY, enabled ? 'on' : 'off')
}

/**
 * Call once at startup. A tapped alert opens its page with `?alert`; when the person chose the
 * iPhone app, the same page is opened there. This page stays behind it, should the app be missing.
 */
export function handAlertToIphoneApp() {
  const url = new URL(location.href)
  if (!url.searchParams.has('alert')) return
  url.searchParams.delete('alert')
  history.replaceState(history.state, '', url)
  if (!opensAlertsInIphoneApp()) return
  location.href = url.pathname === '/' ? 'blob1://chat' : `blob1:/${url.pathname}`
}
