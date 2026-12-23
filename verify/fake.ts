/** The same fake model as `apps/verify/fake.blood`: the answer depends only on the prompt's hash. */
import { createHash } from 'node:crypto'
import { Effect } from 'effect'
import { problem } from '@blob-1/shared'

const seen: string[] = []
/** Ignores the memory view in a prompt, so answers do not depend on the order jobs finish in. */
export const fake = { blind: false }
export const takeRequests = () => seen.splice(0)
export const fakeAnswer = (kind: string, prompt: any, _tools?: unknown, choice?: any): Effect.Effect<any, any> => {
  let system = ''
  let user = ''
  for (const m of prompt.content) {
    const text = typeof m.content === 'string' ? m.content : m.content.map((p: any) => p.text ?? '').join('')
    if (m.role === 'system') system += text
    else if (m.role === 'user') user += text
  }
  if (fake.blind) user = user.slice(Math.max(0, user.indexOf('\n\nCompaction:')))
  const slot = choice ? `${choice.provider}/${choice.model}/${choice.reasoning}` : '-'
  const digest = createHash('sha256').update(`${kind}\n${slot}\n${system}\n${user}`).digest()
  const hex = digest.toString('hex')
  seen.push(hex)
  if (user.length > 60000) return Effect.fail(problem('Prompt is too long for this model'))
  const [pick, size] = [digest[0]!, digest[1]!]
  if (system.includes('Return only one label from') && system.includes('INLINE'))
    return Effect.succeed({ output: { text: pick % 2 === 0 ? 'THREAD' : 'INLINE', content: [], toolCalls: [] }, usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0 } })
  if (pick < 12) return Effect.fail(problem('Refused by content policy'))
  const usage = { inputTokens: 0, cachedTokens: 0, outputTokens: 0 }
  if (pick < 20) return Effect.succeed({ output: { text: '  ', content: [], toolCalls: [] }, usage })
  if (pick < 24) return Effect.succeed({ output: { text: '', content: [], toolCalls: [{ id: 'c', name: 'bash' }] }, usage })
  return Effect.succeed({ output: { text: ` ${hex.repeat((size % 14) + 1)}\n`, content: [], toolCalls: [] }, usage })
}
