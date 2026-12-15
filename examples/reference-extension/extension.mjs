#!/usr/bin/env node
// Minimal zero-dependency reference extension for Blob-1's /ws/extension protocol.
// Runs on Bun or Node 26+ using the built-in WebSocket.

const baseUrl = process.env.BLOB_EXTENSION_URL ?? 'ws://127.0.0.1:7878/ws/extension'
const token = process.env.BLOB_EXTENSION_TOKEN
if (!token) {
  console.error('BLOB_EXTENSION_TOKEN is required')
  process.exit(1)
}

const ws = new WebSocket(baseUrl, { headers: { Authorization: `Bearer ${token}` } })

let seq = 0
const pending = new Map()
let secretValue = null

function rpc(type, payload = {}) {
  const id = String(++seq)
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ type, id, ...payload }))
  })
}

function respond(id, result) {
  ws.send(JSON.stringify({ type: 'response', id, ok: true, result }))
}

function respondError(id, error) {
  ws.send(JSON.stringify({ type: 'response', id, ok: false, error: String(error) }))
}

async function syncSecrets() {
  const status = await rpc('secrets.declare', { secrets: ['DEMO_SECRET'] })
  console.log('[extension] secret status:', JSON.stringify(status))
  if (status.ready) {
    const res = await rpc('secrets.get', { name: 'DEMO_SECRET' })
    secretValue = res.value
    console.log('[extension] loaded DEMO_SECRET (len=' + secretValue.length + ')')
  }
}

async function handleWelcome(msg) {
  console.log('[extension] welcome:', msg.extension_id)
  await rpc('tools.register', {
    tools: [
      {
        name: 'echo',
        description: 'Echo a message and increment the extension KV counter.',
        scope: 'both',
        input_schema: {
          type: 'object',
          required: ['message'],
          properties: {
            message: { type: 'string', description: 'Message to echo' },
          },
        },
      },
    ],
  })
  await rpc('http.enable', { enabled: true })
  await rpc('kv.set', { key: 'boot_count', value: String(Date.now()) })
  await rpc('inbox.push', {
    channel: 'demo-feed',
    channel_name: 'Demo Extension / #feed',
    author: 'reference-extension',
    text: 'Reference extension booted and ready.',
  })
  await syncSecrets()
}

function handleResponse(msg) {
  const waiter = pending.get(msg.id)
  if (!waiter) return
  pending.delete(msg.id)
  if (msg.ok) waiter.resolve(msg.result)
  else waiter.reject(new Error(msg.error ?? 'RPC error'))
}

async function handleToolCall(msg) {
  if (msg.name !== 'echo') {
    respondError(msg.id, `unknown tool: ${msg.name}`)
    return
  }
  const prev = await rpc('kv.get', { key: 'echo_count' })
  const next = (Number(prev.value ?? 0) || 0) + 1
  await rpc('kv.set', { key: 'echo_count', value: String(next) })
  respond(msg.id, {
    content: JSON.stringify({
      echo: msg.arguments?.message ?? '',
      count: next,
      hasSecret: secretValue !== null,
    }),
  })
}

function handleHttpRequest(msg) {
  const bodyText = Buffer.from(msg.body_base64 ?? '', 'base64').toString('utf8')
  const payload = {
    ok: true,
    method: msg.method,
    path: msg.path,
    query: msg.query,
    body: bodyText,
    hasSecret: secretValue !== null,
  }
  respond(msg.id, {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

ws.addEventListener('open', () => {
  console.log('[extension] connected to core')
})

ws.addEventListener('message', async event => {
  const msg = JSON.parse(String(event.data))
  if (msg.type === 'welcome') return handleWelcome(msg)
  if (msg.type === 'response') return handleResponse(msg)
  if (msg.type === 'secrets.updated') {
    console.log('[extension] secrets.updated:', JSON.stringify(msg))
    if (msg.ready) {
      const res = await rpc('secrets.get', { name: 'DEMO_SECRET' })
      secretValue = res.value
      console.log('[extension] unlocked DEMO_SECRET (len=' + secretValue.length + ')')
    }
    return
  }
  if (msg.type === 'tool.call') return handleToolCall(msg)
  if (msg.type === 'http.request') return handleHttpRequest(msg)
})

ws.addEventListener('close', () => {
  console.log('[extension] disconnected')
  process.exit(0)
})
