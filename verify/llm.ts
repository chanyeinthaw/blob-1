/** Sends the same requests from both servers to a scripted provider, then compares what it received and what came back. */
import { mkdirSync, rmSync, cpSync } from 'node:fs'
import { join } from 'node:path'
import { Database } from 'bun:sqlite'
import { ConfigProvider, Effect, Layer, Logger, PubSub, Schema } from 'effect'
import { Prompt, Tool } from 'effect/ai'
import { FetchHttpClient } from 'effect/http'
import { BunCrypto, BunServices } from '@effect/platform-bun'
import { decide } from '@blob-1/llm/decision'
import { generate } from '@blob-1/llm'
import { LanguageLive } from '@blob-1/llm/live'
import { modelOperations } from '@blob-1/llm/models'
import { Changes } from '@blob-1/shared'
import { Vault } from '@blob-1/secrets/vault'
import { sqliteLayer } from '@blob-1/storage/sqlite'
import { Random } from './calls.ts'
import { data, dump, show } from './common.ts'
import { runBlood, type PlannedCall } from './sides.ts'

const args = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')))
const seed = Number(args.seed ?? 1)
const r = new Random(seed)
const maybe = <T>(p: number, make: () => T) => (r.next() < p ? make() : undefined)
const work = join(data, 'llm-' + seed)
rmSync(work, { recursive: true, force: true })
for (const side of ['ts', 'blood']) mkdirSync(join(work, side), { recursive: true })

/** What the provider answers to each call, tried in order. The last one repeats. */
type Answer = { status: number; body: unknown; headers?: Record<string, string> }
const scripts: Answer[][] = []
interface Received { call: number; method: string; path: string; headers: Record<string, string | null>; body: unknown }
const received: Record<'ts' | 'blood', Received[]> = { ts: [], blood: [] }
const provider = Bun.serve({
  port: 0,
  async fetch(q) {
    const side = q.headers.get('user-agent')?.startsWith('blob-1') ? 'blood' : 'ts'
    const text = await q.text()
    const path = new URL(q.url).pathname
    const call = Number(/call-(\d+)-/.exec(text)?.[1] ?? /call-(\d+)-/.exec(path)?.[1] ?? -1)
    const list = received[side]
    const tries = list.filter(x => x.call === call).length
    const headers = Object.fromEntries(['authorization', 'x-opencode-session', 'content-type'].map(h => [h, q.headers.get(h)]))
    if (args.log) console.log(side, call, q.method, path, tries)
    list.push({ call, method: q.method, path, headers, body: text ? JSON.parse(text) : null })
    if (path.endsWith('/models')) return Response.json({ data: [{ id: 'gpt-5', context_window: 1000 }, { id: 'new', extra: 1 }] })
    const script = scripts[call] ?? [{ status: 500, body: 'unscripted' }]
    const answer = script[Math.min(tries, script.length - 1)]!
    return new Response(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json', ...answer.headers } })
  },
})
const base = `http://localhost:${provider.port}`

const words = ['hello', 'မင်္ဂလာပါ', '🎉', 'a "quote"', 'line\nbreak', '<tag>', '\\back', '']
const text = () => r.pick(words) + r.pick(words)
const jsonArgs = () => r.pick(['{"command":"ls"}', '{ "command": "ls",\n "n": 3 }', '{"a":{"b":[1,2.5,null,true]},"é":"🎉"}', '{}'])
const usage = (style: string) =>
  style === 'responses'
    ? { input_tokens: r.below(900), output_tokens: r.below(90), total_tokens: 1, input_tokens_details: { cached_tokens: r.below(9) }, output_tokens_details: { reasoning_tokens: 0 } }
    : { prompt_tokens: r.below(900), completion_tokens: r.below(90), total_tokens: 1, ...maybe(0.6, () => ({ prompt_tokens_details: r.pick([{ cached_tokens: r.below(9) }, null, {}]) })) }
const success = (style: string, broken: boolean) => {
  const calls = Array.from({ length: broken ? 1 : r.below(3) }, (_, i) => ({ id: 'c' + i + r.below(99), name: 'bash', arguments: broken ? r.pick(['{bad', '', '[1,']) : jsonArgs() }))
  if (style === 'responses')
    return {
      id: 'r', created_at: 1, model: 'm', object: 'response', status: 'completed', incomplete_details: null, error: null, metadata: {}, parallel_tool_calls: true, temperature: 1, tool_choice: 'auto', tools: [], top_p: 1,
      output: [
        ...(r.next() < 0.5 ? [{ type: 'reasoning', id: 'rs' + r.below(9), summary: r.pick([[], [{ type: 'summary_text', text: text() }], [{ type: 'summary_text', text: 'one' }, { type: 'summary_text', text: 'two' }]]), encrypted_content: r.pick(['ENC', null]) }] : []),
        ...(r.next() < 0.7 ? [{ type: 'message', id: 'ms', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: text(), annotations: [], logprobs: [] }] }] : []),
        ...calls.map(c => ({ type: 'function_call', id: 'fc' + c.id, call_id: c.id, name: c.name, arguments: c.arguments, status: 'completed' })),
      ],
      usage: usage(style),
    }
  return {
    id: 'r', created: 1, model: 'm', object: 'chat.completion',
    choices: r.next() < 0.03 ? [] : [{ index: 0, finish_reason: 'stop', message: {
      role: 'assistant', content: r.pick([text(), null, '']), ...maybe(0.4, () => ({ [r.pick(['reasoning', 'reasoning_content'])]: text() })),
      ...(calls.length && { tool_calls: calls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments }, ...maybe(0.3, () => ({ extra_content: { google: { sig: 'x' } } })) })) }),
    } }],
    ...maybe(0.9, () => ({ usage: usage(style) })),
  }
}
const error = (): Answer =>
  r.pick<() => Answer>([
    () => ({ status: 400, body: { error: { message: 'prompt is too long', type: 'invalid_request_error', code: r.pick(['context_length_exceeded', null, 12]) } } }),
    () => ({ status: r.pick([401, 403, 404, 409, 422, 402, 418]), body: r.pick<unknown>(['nope', { error: { message: 'bad' } }, '', 'x'.repeat(300)]), headers: { 'x-request-id': 'RID' } }),
    () => ({ status: 429, body: { error: { message: 'q', code: 'insufficient_quota' } } }),
    () => ({ status: 429, body: { error: { message: 'q', type: 'billing_insufficient_balance' } }, headers: { 'retry-after': '0' } }),
    () => ({ status: 400, body: { error: 'just text', code: 'why' } }),
    () => ({ status: 429, body: [{ error: { message: 'q', status: 'RESOURCE_EXHAUSTED' } }], headers: { 'retry-after': '0' } }),
    () => ({ status: r.pick([500, 503]), body: r.pick<unknown>([{ error: { message: 'boom', type: null } }, '<html>']) }),
    () => ({ status: 200, body: r.pick<unknown>(['garbage', { id: 'x' }, []]) }),
  ])()
const slow: Answer = { status: 429, body: { error: { message: 'slow down', type: 'rate_limit' } }, headers: { 'retry-after': '0' } }
const script = (style: string): Answer[] => {
  const good = { status: 200, body: success(style, false) }
  const bad = { status: 200, body: success(style, true) }
  return r.pick<() => Answer[]>([() => [good], () => [good], () => [good], () => [slow, slow, good], () => [slow], () => [bad, good], () => [bad], () => [bad, slow, good], () => [error()], () => [error()]])()
}

const part = () =>
  r.pick<() => any>([
    () => ({ kind: 'text', text: text(), item_id: maybe(0.5, () => 'ms1') }),
    () => ({ kind: 'reasoning', text: text(), item_id: maybe(0.7, () => 'rs' + r.below(2)), encrypted: maybe(0.5, () => 'E'), field: maybe(0.5, () => r.pick(['reasoning', 'reasoning_content'])) }),
    () => ({ kind: 'call', id: 'c' + r.below(9), name: 'bash', arguments: jsonArgs(), item_id: maybe(0.5, () => 'fc1'), extra: maybe(0.3, () => '{"google":{"sig":"x"}}') }),
  ])()
const tools = [
  { name: 'bash', description: 'Run a command', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'], additionalProperties: false } },
  { name: 'read', description: '', parameters: { type: 'object', properties: {}, additionalProperties: true } },
]
const providers = { chat: 'completions', go: 'opencode-go', resp: 'responses' } as const
const list: PlannedCall[] = []
const add = (fn: string, ...a: any[]) => list.push({ fn, args: a })
const slot = (p: string) => ({ provider: p, model: r.pick(['gpt-5', 'gpt-4o', 'o3', 'gpt-5-chat', 'gpt-5.1-chat-x', 'gemini', 'ft:gpt-4', 'codex-1', 'chatgpt-4']), reasoning: r.pick(['off', 'low', 'max']) })
const decision = (style: string): Answer[] => {
  const odds = r.pick<unknown>([{ Yes: 0.75, no: 0.25 }, { yes: 0.5 }, {}, { Yes: 3 }])
  const answer = { answers: { decision: { choice: r.pick(['Yes', 'yes', 'maybe']), probabilities: odds } }, ...maybe(0.5, () => ({ usage: { input_tokens: 5, output_tokens: 1 } })) }
  return style === 'decision' ? [r.pick<Answer>([{ status: 200, body: answer }, { status: 200, body: { success: r.next() < 0.8, result: answer } }, { status: 500, body: 'x' }, { status: 200, body: '?' }])] : [{ status: 200, body: { ...success('completions', false), choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: r.pick(['Yes', 'no.', ' YES!! ', 'perhaps']) } }] } }]
}
for (let i = 0; i < Number(args.count ?? 120); i++) {
  const mark = `call-${i}-`
  const roll = r.next()
  if (roll < 0.7) {
    const p = r.pick(Object.keys(providers) as (keyof typeof providers)[])
    scripts[i] = script(providers[p])
    const prompt: any[] = [{ role: 'system', text: text() }, { role: 'user', text: mark + text(), images: maybe(0.3, () => [{ mime: 'image/png', hex: '0102ff' }]) }]
    for (let n = r.below(5); n > 0; n--) prompt.push(r.pick<() => any>([() => ({ role: 'assistant', parts: Array.from({ length: 1 + r.below(4) }, part) }), () => ({ role: 'tool', id: 'c1', text: text() }), () => ({ role: 'user', text: text() })])())
    const slotless = r.next() < 0.2
    /** Without an explicit model the slots decide, and those all point at the chat provider. */
    if (slotless) scripts[i] = script('completions')
    add('generate', r.pick(['chat', 'task', 'utility', 'compaction']), prompt, r.pick([[], tools]), slotless ? null : slot(p), maybe(0.6, () => 'key ' + i) ?? null)
  } else if (roll < 0.9) {
    scripts[i] = decision(r.next() < 0.5 ? 'decision' : 'utility')
    add('decide', mark + text(), 'Pick', r.pick([[{ label: 'Yes', description: 'y' }, { label: 'no', description: '' }], [{ label: 'Yes', description: 'a' }, { label: 'no', description: 'b' }, { label: 'Yes', description: 'last' }], [{ label: 'one', description: '' }]]))
  } else
    r.pick<() => void>([
      () => add('models'),
      () => add('setSlot', r.pick(['utility', 'compaction']), r.pick(['chat', null]), r.pick(['gpt-5', null]), r.pick(['low', null])),
      () => add('setSlot', 'decision', ...r.pick([['judge', 'org/judge-1'], [null, null], ['cf', '@cf/org/judge']] as const), null),
      () => add('refresh', r.pick(['chat', 'judge', 'missing'])),
      () => add('removeProvider', r.pick(['chat', 'spare'])),
      () => add('addProvider', r.pick(['spare', ' ']), 'completions', r.pick([base + '/v1/', 'ftp://x', 'nope', 'http://']), r.pick(['k', null]), r.pick([[], ['m1', 'm2']])),
      () => add('setApi', 'spare', r.pick(['responses', 'decision'])),
    ])()
}

/** Fills the database once, so both sides read the same encrypted keys. */
const setup: Effect.Effect<any, any, any> = Effect.gen(function* () {
  yield* (yield* Vault).unlock('app key', 'password', true)
  const o = yield* modelOperations
  for (const [id, api] of Object.entries({ ...providers, judge: 'decision', cf: 'decision' }))
    yield* o.providersAdd({ id, api, baseUrl: base + (id === 'cf' ? '/api.cloudflare.com/run' : id === 'judge' ? '/judge' : '/v1//'), apiKey: 'secret-' + id, models: ['gpt-5', 'gemini', 'org/judge-1', '@cf/org/judge'] } as any)
  yield* o.modelsSetMain({ provider: 'chat', model: 'gpt-5', reasoning: 'medium' })
  yield* o.modelsSetUtility({ provider: 'chat', model: 'gpt-5' })
  yield* o.modelsSetCompaction({ provider: 'chat', model: 'gemini', reasoning: 'off' })
  yield* o.modelsSetDecision({ provider: 'judge', model: 'org/judge-1' })
})

const toPrompt = (messages: any[]) =>
  Prompt.make(
    messages.map(m => {
      if (m.role === 'system') return { role: 'system', content: m.text }
      if (m.role === 'user') return { role: 'user', content: [Prompt.textPart({ text: m.text }), ...(m.images ?? []).map((i: any) => Prompt.filePart({ mediaType: i.mime, data: Uint8Array.from(Buffer.from(i.hex, 'hex')) }))] }
      if (m.role === 'tool') return { role: 'tool', content: [Prompt.toolResultPart({ id: m.id, name: 'bash', result: m.text, providerExecuted: false, isFailure: false })] }
      return {
        role: 'assistant',
        content: m.parts.map((p: any) => {
          const options = { openai: { itemId: p.item_id ?? null, encryptedContent: p.encrypted ?? null }, 'openai-compat': { reasoningField: p.field ?? null, extraContent: p.extra ? JSON.parse(p.extra) : null } } as any
          if (p.kind === 'text') return Prompt.textPart({ text: p.text, options })
          if (p.kind === 'reasoning') return Prompt.reasoningPart({ text: p.text, options })
          return Prompt.toolCallPart({ id: p.id, name: p.name, params: JSON.parse(p.arguments), providerExecuted: false, options })
        }),
      }
    }) as any,
  )
const fromContent = (content: readonly any[]) =>
  content.flatMap(p => {
    const [o, c] = [p.metadata?.openai ?? {}, p.metadata?.['openai-compat'] ?? {}]
    const empty = { text: null, id: null, name: null, arguments: null, item_id: o.itemId ?? null, encrypted: null, field: null, extra: null }
    if (p.type === 'text') return [{ ...empty, kind: 'text', text: p.text }]
    if (p.type === 'reasoning') return [{ ...empty, kind: 'reasoning', text: p.text, encrypted: o.encryptedContent ?? null, field: c.reasoningField ?? null }]
    if (p.type === 'tool-call') return [{ ...empty, kind: 'call', id: p.id, name: p.name, arguments: p.params, extra: c.extraContent ? JSON.stringify(c.extraContent) : null }]
    return []
  })
const ops = (name: string, input: any) => Effect.flatMap(modelOperations, (o: any) => o[name](input)).pipe(Effect.as(null))
const run: Record<string, (...a: any[]) => Effect.Effect<any, any, any>> = {
  generate: (kind, prompt, given, choice, key) =>
    generate(kind, toPrompt(prompt), given.map((t: any) => Tool.dynamic(t.name, { description: t.description, parameters: t.parameters, success: Schema.Unknown })), choice ?? undefined, key ?? undefined).pipe(
      Effect.map(g => ({ text: g.output.text, parts: fromContent(g.output.content), input: g.usage.inputTokens, cached: g.usage.cachedTokens, output: g.usage.outputTokens })),
    ),
  decide: (state, instructions, criteria) => decide({ state, instructions, criteria }),
  models: () => Effect.flatMap(modelOperations, o => o.modelsGet()),
  refresh: id => Effect.flatMap(modelOperations, o => o.providersRefresh({ id })).pipe(Effect.map(x => x.count)),
  addProvider: (id, api, baseUrl, apiKey, models) => ops('providersAdd', { id, api, baseUrl, apiKey: apiKey ?? undefined, models }),
  setApi: (id, api) => ops('providersSetApi', { id, api }),
  setKey: (id, apiKey) => ops('providersSetKey', { id, apiKey }),
  removeProvider: id => ops('providersRemove', { id }),
  setSlot: (name, provider, model, reasoning) => ops({ utility: 'modelsSetUtility', compaction: 'modelsSetCompaction', decision: 'modelsSetDecision' }[name as string]!, { provider: provider ?? undefined, model: model ?? undefined, reasoning: reasoning ?? undefined }),
}
const services = Layer.mergeAll(Logger.layer([]), sqliteLayer(join(work, 'ts')), FetchHttpClient.layer, BunServices.layer, BunCrypto.layer, Layer.effect(Changes, PubSub.sliding<string>(16)), ConfigProvider.layer(ConfigProvider.fromUnknown({})))
const all = LanguageLive.pipe(Layer.provideMerge(Vault.layer), Layer.provideMerge(services))
await Effect.runPromise(setup.pipe(Effect.provide(all), Effect.scoped) as Effect.Effect<any>)
{
  const db = new Database(join(work, 'ts/agent.db'))
  db.exec('pragma wal_checkpoint(truncate)')
  db.close()
}
cpSync(join(work, 'ts/agent.db'), join(work, 'blood/agent.db'))

const [ts, blood] = await Promise.all([
  Effect.runPromise(
    Effect.gen(function* () {
      yield* (yield* Vault).unlock('app key')
      return yield* Effect.forEach(list, ({ fn, args }) => run[fn]!(...args).pipe(Effect.map(ok => ({ ok: ok ?? null })), Effect.catch((e: any) => Effect.succeed({ error: String(e.message) }))))
    }).pipe(Effect.provide(all), Effect.scoped) as Effect.Effect<any[]>,
  ),
  runBlood(join(work, 'blood'), [{ fn: 'vault.unlock', args: ['app key', null, false] }, ...list.map(c => ({ fn: 'llm.' + c.fn, args: c.args }))], 'llm').then(x => x.slice(1)),
])
provider.stop(true)

/** Each engine words a JSON syntax error its own way, and one TypeScript message has a typo. Everything else must match. */
const plain = (s: string) => s.replace('Faled to', 'Failed to').replace(/(JSON parse tool parameters: ).*?(?=\. Retry with|$)/gs, '$1…').replace(/(Invalid response: ).*$/s, '$1…')
const masked = (q: unknown) => show(JSON.parse(JSON.stringify(q), (_, v) => (typeof v === 'string' ? plain(v) : v)))
/** Failures outside a model request only have to fail on both sides: their texts come from the HTTP library. */
const comparable = (fn: string, reply: any) => {
  if ('error' in reply) return fn === 'generate' ? show({ error: plain(reply.error) }) : 'error'
  if (fn !== 'generate') return show(reply.ok)
  return show({ ...reply.ok, parts: reply.ok.parts.map((p: any) => ({ ...p, arguments: typeof p.arguments === 'string' ? JSON.parse(p.arguments) : p.arguments })) })
}
const failures: string[] = []
const differ = (what: string, a: string, b: string) => {
  if (a === b) return
  let at = 0
  while (a[at] === b[at]) at++
  failures.push(`${what}\n    ts    …${a.slice(Math.max(0, at - 100), at + 160)}\n    blood …${b.slice(Math.max(0, at - 100), at + 160)}`)
}
list.forEach((c, i) => differ(`#${i} ${c.fn} ${c.fn === 'generate' ? '' : JSON.stringify(c.args)}`, comparable(c.fn, ts[i]), comparable(c.fn, blood[i])))
differ('number of requests', String(received.ts.length), String(received.blood.length))
received.ts.forEach((q, i) => differ(`request ${i} (call ${q.call})`, masked(q), masked(received.blood[i] ?? null)))
const [left, right] = [dump(join(work, 'ts/agent.db')), dump(join(work, 'blood/agent.db'))]
/** Encrypted values are random, and the usage clock can tick between the two sides. */
const steady = (lines: string[] | undefined) => (lines ?? []).map(l => l.replace(/enc:v1:[^"]*/g, 'enc').replace(/"ts":\d+/, '"ts":0')).sort()
for (const [table, lines] of left.out) differ('table ' + table, show(steady(lines)), show(steady(right.out.get(table))))
const failed = ts.filter(x => 'error' in x).length
console.log(`llm ${seed}: ${list.length} calls, ${received.ts.length} requests, ${failed} expected errors, ${failures.length} differences`)
for (const f of failures.slice(0, Number(args.show ?? 6))) console.log('  ' + f)
if (!failures.length) rmSync(work, { recursive: true, force: true })
process.exit(failures.length ? 1 : 0)
