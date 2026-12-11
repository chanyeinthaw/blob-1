import { Effect } from 'effect'

import type { Fetched, InboundMessageInput } from '../agent/protocol/index.ts'

export interface TriageMessage {
  readonly place: InboundMessageInput['place']
  readonly author: InboundMessageInput['author']
  readonly text: string
  readonly quote: InboundMessageInput['quote']
  readonly attachments: InboundMessageInput['attachments']
  readonly location: string
}

const parseRespond = (answer: string) => {
  const trimmed = answer.trim().replace(/[.!]+$/u, '')
  return trimmed.toLowerCase() === 'respond'
}

const parseInline = (answer: string) => {
  const trimmed = answer.trim().replace(/[.]+$/u, '')
  return trimmed.toLowerCase() === 'inline'
}

const completeUtility = (system: string, prompt: string) =>
  Agent.Llm.complete('utility', {
    system,
    messages: [{ type: 'user', text: prompt }],
    tools: [],
    kind: 'utility',
  }).pipe(Effect.map(response => response.text))

const decide = (state: string, instructions: string, respond: string, ignore: string) =>
  Agent.Decision.decide({
    state,
    instructions,
    criteria: [
      { key: 'RESPOND', description: respond },
      { key: 'IGNORE', description: ignore },
    ],
  })

const inlineDecision = (state: string, instructions: string) =>
  Agent.Decision.decide({
    state,
    instructions,
    criteria: [
      {
        key: 'INLINE',
        description: 'Quick question, greeting, casual acknowledgement, or short factual answer.',
      },
      {
        key: 'THREAD',
        description:
          'Multi-step work, debugging, files, code changes, or a longer explanation/discussion.',
      },
    ],
  })

const historyLines = (history: ReadonlyArray<Fetched>, botId: string | null) =>
  history.map(message => {
    const label = botId === message.author.id ? '[assistant] ' : message.author.bot ? '[bot] ' : ''
    return `${label}${message.author.name}: ${message.text}`
  })

const burstLines = (burst: ReadonlyArray<TriageMessage>) =>
  burst.map(inbound => {
    const label = inbound.author.bot ? '[bot] ' : ''
    let line = `${label}${inbound.author.name}: ${inbound.text}`
    if (inbound.quote !== null) {
      const quoteLabel = inbound.quote.author.bot ? '[bot] ' : ''
      line += ` [quoting ${quoteLabel}${inbound.quote.author.name}: ${inbound.quote.text}]`
    }
    if (inbound.attachments.length > 0) {
      line += ` [attachments: ${inbound.attachments.map(file => file.name).join(', ')}]`
    }
    return line
  })

const triagePrompt = (
  botName: string | null,
  botId: string | null,
  history: ReadonlyArray<Fetched>,
  burst: ReadonlyArray<TriageMessage>,
) => {
  const first = burst[0]
  if (first === undefined) return ''
  const sections = []
  if (botName !== null && botName.trim() !== '') sections.push(`Assistant name: ${botName}`)
  sections.push(`Where: ${first.location}`)
  const recent = history.slice(-10)
  if (recent.length > 0)
    sections.push(`Recent messages:\n${historyLines(recent, botId).join('\n')}`)
  if (burst.length === 1) {
    const inbound = first
    if (inbound.quote !== null) {
      const label = inbound.quote.author.bot ? '[bot] ' : ''
      sections.push(`Quoted (${label}${inbound.quote.author.name}): ${inbound.quote.text}`)
    }
    if (inbound.attachments.length > 0) {
      sections.push(`Attachments: ${inbound.attachments.map(file => file.name).join(', ')}`)
    }
    const label = inbound.author.bot ? '[bot] ' : ''
    sections.push(`Latest message (${label}${inbound.author.name}): ${inbound.text}`)
  } else {
    sections.push(`Incoming burst (oldest to newest):\n${burstLines(burst).join('\n')}`)
  }
  return sections.join('\n\n')
}

export const decideRespond = Effect.fn('Discord.decideRespond')(
  // oxlint-disable-next-line eslint/complexity -- the Auto-respond gate mirrors the decision/utility fallback policy.
  function* (
    botId: string | null,
    botName: string | null,
    history: ReadonlyArray<Fetched>,
    burst: ReadonlyArray<TriageMessage>,
  ) {
    const first = burst[0]
    if (first === undefined) return false
    const prompt = triagePrompt(botName, botId, history, burst)
    const recent = history.slice(-10)
    const participatingThread =
      first.place.thread !== null && botId !== null && recent.some(m => m.author.id === botId)
    const target = botName ?? 'the assistant'
    const identity = botName === null ? 'an AI assistant' : `the AI assistant ${botName}`
    const placeKind = first.place.thread === null ? 'a group chat channel' : 'a chat thread'
    const instructions = participatingThread
      ? `You decide whether ${identity} in a chat thread where ${target} is already participating should answer the latest incoming messages. Reply with one word, RESPOND or IGNORE. In a thread where ${target} is participating, lean toward RESPOND: reply RESPOND if any incoming message is a follow-up, question, feedback or request that could be meant for ${target}. Reply IGNORE only when every incoming message is people clearly talking among themselves, explicitly addressing another person or another [bot]/assistant by name, or needs no reply from ${target}.`
      : `You decide whether ${identity} in ${placeKind} should answer the latest incoming messages. Reply with one word, RESPOND or IGNORE. Reply RESPOND if any incoming message is clearly addressed to ${target}, asks ${target} a direct question or request, or continues a conversation with ${target}. Never chime in uninvited. Reply IGNORE when every incoming message is people talking to each other, addressing another person or another [bot]/assistant by name, talking about ${target} in third person, or unclear.`
    const respondDescription = participatingThread
      ? `Any incoming message in the burst is a follow-up, question, feedback, or request plausibly meant for ${target} in this thread.`
      : `Any incoming message in the burst is clearly addressed to ${target}, asks ${target} a direct question/request, or continues an active conversation with ${target}.`
    const ignoreDescription = participatingThread
      ? `All incoming messages in the burst are people clearly talking among themselves, explicitly addressing another person or another bot/assistant by name, or no reply from ${target} is needed.`
      : `All incoming messages in the burst are people talking to each other, addressing another person or another bot/assistant by name, talking about ${target} in third person, or ambiguous chatter not directed at ${target}.`
    const answer = yield* decide(prompt, instructions, respondDescription, ignoreDescription).pipe(
      Effect.result,
    )
    if (answer._tag === 'Success') {
      const threshold = participatingThread ? 0.5 : 0.65
      return (
        answer.success.choice.toLowerCase() === 'respond' && answer.success.probability >= threshold
      )
    }
    const fallback = yield* completeUtility(instructions, prompt).pipe(Effect.result)
    return fallback._tag === 'Success' && parseRespond(fallback.success)
  },
)

const INLINE_PROMPT =
  "Decide how a team chat bot should answer this message. Reply 'inline' for a quick question, greeting or short answer, or 'thread' when it needs work, several messages, files or a longer discussion. Reply with one word."

export const decideInline = Effect.fn('Discord.decideInline')(function* (
  history: ReadonlyArray<Fetched>,
  inbound: TriageMessage,
) {
  const recent = history.map(message => `${message.author.name}: ${message.text}`).join('\n')
  const quote = inbound.quote?.text ?? ''
  const attachments = inbound.attachments.map(file => file.name).join(', ')
  const prompt = `Recent messages:\n${recent}\nMessage: ${inbound.text}\nQuote: ${quote}\nAttachments: ${attachments}`
  const answer = yield* inlineDecision(prompt, INLINE_PROMPT).pipe(Effect.result)
  if (answer._tag === 'Success') return answer.success.choice.toLowerCase() === 'inline'
  const fallback = yield* completeUtility(INLINE_PROMPT, prompt).pipe(Effect.result)
  return fallback._tag === 'Success' && parseInline(fallback.success)
})

export const generateThreadTitle = (prompt: string) =>
  Agent.Llm.complete('utility', {
    system:
      'Write a short title (max 6 words) for a chat thread that starts with this message. Reply with the title only.',
    messages: [{ type: 'user', text: prompt }],
    tools: [],
    kind: 'utility',
  }).pipe(
    Effect.map(response => {
      const title = response.text
        .trim()
        .replace(/^["']+|["']+$/gu, '')
        .split(/\s+/u)
        .filter(word => word !== '')
        .slice(0, 6)
        .join(' ')
      const shortened = [...title].slice(0, 100).join('')
      return shortened === '' ? null : shortened
    }),
    Effect.orElseSucceed(() => null),
  )
