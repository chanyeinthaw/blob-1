{
  let sequence = 0
  const pending = new Map()
  const listeners = new Set()
  const ready = new Promise(resolve => {
    const connect = event => {
      if (event.source !== parent || event.data !== 'blob-1:connect' || !event.ports[0]) return
      window.removeEventListener('message', connect)
      const port = event.ports[0]
      port.addEventListener('message', ({ data }) => {
        if (data.change) {
          for (const listener of listeners) listener(data.change)
          return
        }
        const request = pending.get(data.id)
        if (!request) return
        pending.delete(data.id)
        if (data.error) request.reject(new Error(data.error))
        else request.resolve(data.result)
      })
      port.start()
      resolve(port)
    }
    window.addEventListener('message', connect)
  })
  const call = async (method, args) => {
    const port = await ready
    const id = ++sequence
    return new Promise((resolve, reject) => {
      port.postMessage({ id, method, args })
      pending.set(id, { resolve, reject })
    })
  }
  window.blob1 = {
    params: window.blob1Params,
    kv: {
      get: key => call('kv.get', { key }),
      list: (prefix = '') => call('kv.list', { prefix }),
      set: (key, value) => call('kv.set', { key, value }),
      delete: key => call('kv.delete', { key }),
    },
    functions: {
      list: (extension = '') => call('functions.list', { extension }),
      call: (extension, name, args = {}, timeout = 300) =>
        call('functions.call', { extension, name, arguments: args, timeout }),
    },
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    window: {
      setTitle: title => call('window.title', { title }),
      minimize: () => call('window.minimize', {}),
      close: () => call('window.close', {}),
    },
  }
}
