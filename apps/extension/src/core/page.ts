/** Helpers for the part of a service that runs in its site, before the site's own scripts. Keep it small. */
import type { PageEvent } from './frames.ts'

/** Passes something on to the background, through `relay.ts`. Never pass a token on. */
export const tell = (event: Omit<PageEvent, 'from'>) =>
  window.postMessage({ from: 'blob-1', ...event }, window.location.origin)

type Listener = Readonly<{ message: (text: string) => void; close: () => void }>

/** Hears the sockets that the page opens, for which `listen` returns a listener. */
export function watchSockets(listen: (url: URL) => Listener | undefined) {
  window.WebSocket = class WebSocket extends window.WebSocket {
    constructor(url: string | URL, protocols?: string | Array<string>) {
      super(url, protocols)
      const listener = listen(new URL(this.url))
      if (listener === undefined) return
      this.addEventListener('message', (event: MessageEvent<string | Blob | ArrayBuffer>) => {
        if (Object.prototype.toString.call(event.data) === '[object String]')
          listener.message(String(event.data))
      })
      this.addEventListener('close', listener.close)
    }
  }
}

/** Reads the answers to the page's requests, where `isWanted`. */
export function watchResponses(
  isWanted: (url: URL) => boolean,
  read: (url: URL, text: string) => void,
) {
  const nativeFetch = window.fetch
  window.fetch = async (...args) => {
    const response = await nativeFetch(...args)
    if (response.url !== '' && isWanted(new URL(response.url))) {
      const { url } = response
      response
        .clone()
        .text()
        .then(text => read(new URL(url), text))
        // The page gave up on it, or it is not what it was.
        .catch(() => undefined)
    }
    return response
  }
  window.XMLHttpRequest = class XMLHttpRequest extends window.XMLHttpRequest {
    constructor() {
      super()
      this.addEventListener('load', () => {
        if (this.responseURL === '' || (this.responseType !== '' && this.responseType !== 'text'))
          return
        const url = new URL(this.responseURL)
        if (isWanted(url)) read(url, this.responseText)
      })
    }
  }
}
