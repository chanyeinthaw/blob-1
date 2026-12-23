/** A small MCP server for tests. It logs what it receives, so both clients can be compared. */
import { appendFileSync } from 'node:fs'

export const catalog = {
  tools: [
    { name: 'echo', description: 'Echoes မင်္ဂလာပါ', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
    { name: 'fail', description: 'Always fails', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true, title: 'Fail' } },
    { name: 'image', title: 'Picture', inputSchema: { type: 'object' }, outputSchema: { type: 'object' } },
    { name: 'later', inputSchema: { type: 'object' }, execution: { taskSupport: 'required' } },
    ...Array.from({ length: 12 }, (_, i) => ({ name: 'bulk' + i, description: 'one of many', inputSchema: { type: 'object' } })),
  ],
  prompts: [{ name: 'greet', description: 'Says hi', arguments: [{ name: 'who', required: true }] }],
  resources: [{ name: 'notes', uri: 'file:///notes.txt', mimeType: 'text/plain' }],
}
/** Two pages for tools, one for the rest. */
const page = (kind: 'tools' | 'prompts' | 'resources', cursor?: string) =>
  kind !== 'tools' ? { [kind]: catalog[kind] } : cursor ? { tools: catalog.tools.slice(5) } : { tools: catalog.tools.slice(0, 5), nextCursor: 'more' }

/** The answer to a request, or nothing for a notification. */
export const answer = (mode: string, m: any): any => {
  if (m.id === undefined || !m.method) return
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: m.id, result })
  const error = (code: number, message: string) => ({ jsonrpc: '2.0', id: m.id, error: { code, message } })
  switch (m.method) {
    case 'initialize': {
      const wanted = m.params.protocolVersion
      if (mode === 'refuse') return error(-32600, 'Go away')
      const version = mode === 'old' ? '2025-03-26' : mode === 'middle' ? '2025-06-18' : mode === 'ancient' ? '2024-11-05' : wanted
      const all = { tools: {}, prompts: {}, resources: {} }
      return reply({ protocolVersion: version, capabilities: mode === 'bare' ? {} : mode === 'toolsonly' ? { tools: {} } : all, serverInfo: { name: 'test', version: '1' }, instructions: 'x' })
    }
    case 'tools/list':
    case 'prompts/list':
    case 'resources/list':
      if (mode === 'loop' && m.method === 'tools/list') return reply({ tools: [], nextCursor: 'same' })
      return reply(page(m.method.split('/')[0], m.params?.cursor))
    case 'tools/call':
      if (m.params.name === 'fail') return reply({ content: [{ type: 'text', text: 'broken' }], isError: true })
      if (m.params.name === 'bulk0') return error(-32602, 'bad arguments')
      if (m.params.name === 'image') return reply({ content: [{ type: 'image', data: 'AQI=', mimeType: 'image/png' }], structuredContent: { a: [1, { b: null }] } })
      return reply({ content: [{ type: 'text', text: JSON.stringify(m.params.arguments) }] })
    case 'prompts/get':
      return reply({ messages: [{ role: 'user', content: { type: 'text', text: 'hi ' + m.params.arguments?.who } }] })
    case 'resources/read':
      return m.params.uri === 'file:///notes.txt' ? reply({ contents: [{ uri: m.params.uri, mimeType: 'text/plain', text: 'note' }] }) : error(-32002, 'Not found')
    default:
      return error(-32601, 'nope')
  }
}

if (import.meta.main) {
  const [mode = 'plain'] = process.argv.slice(2)
  const log = 'stdio-' + mode + '.log'
  const say = (m: unknown) => process.stdout.write(JSON.stringify(m) + '\n')
  appendFileSync(log, `env ${process.env.TOKEN ?? '-'} ${process.env.BLOB_1_APP_KEY ?? '-'}\n`)
  if (mode === 'exit') process.exit(3)
  if (mode === 'noise') process.stdout.write('starting up...\n')
  process.stderr.write('log line\n'.repeat(5000))
  let text = ''
  for await (const chunk of Bun.stdin.stream()) {
    text += new TextDecoder().decode(chunk)
    const lines = text.split('\n')
    text = lines.pop()!
    for (const line of lines) {
      appendFileSync(log, line + '\n')
      const m = JSON.parse(line)
      if (m.method === 'tools/call') {
        say({ jsonrpc: '2.0', method: 'notifications/progress', params: {} })
        say({ jsonrpc: '2.0', id: 'ping-1', method: 'ping' })
        say({ jsonrpc: '2.0', id: 'ask-1', method: 'roots/list' })
        process.stdout.write('\n')
        if (m.params.name === 'bulk5') process.exit(0)
      }
      const reply = answer(mode, m)
      if (reply) say(reply)
    }
  }
}
