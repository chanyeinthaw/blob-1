import * as NodeReadline from 'node:readline'

import { Effect, Schema } from 'effect'

import { AppKey } from '../store/crypto.ts'

export class CliInputError extends Schema.TaggedError<
  CliInputError,
  { readonly brand: unique symbol }
>()('CliInputError', { message: Schema.String }) {}

const decodeAppKey = Schema.decodeUnknownEffect(AppKey)

const canPromptHidden = () => process.stdin.isTTY === true && process.stdout.isTTY === true

export const validatePassphrase = (raw: string, label: string) => {
  if (raw.length === 0)
    return Effect.fail(new CliInputError({ message: `${label} cannot be empty` }))
  if (raw.includes('\0')) {
    return Effect.fail(new CliInputError({ message: `${label} cannot contain NUL bytes` }))
  }
  return decodeAppKey(raw).pipe(
    Effect.mapError(() => new CliInputError({ message: `${label} is not a valid app key` })),
  )
}

export const promptHidden = (prompt: string, cancelMessage: string) =>
  Effect.tryPromise({
    try: () =>
      new Promise<string>((resolvePromise, rejectPromise) => {
        if (!canPromptHidden()) {
          rejectPromise(new Error('cannot prompt for a key without a terminal'))
          return
        }
        const stdin = process.stdin
        const stdout = process.stdout
        let value = ''
        let settled = false
        const finish = (complete: () => void) => {
          if (settled) return
          settled = true
          stdin.off('keypress', onKeypress)
          stdin.setRawMode(false)
          stdin.pause()
          stdout.write('\n')
          complete()
        }
        const onKeypress = (str: string | undefined, key: NodeReadline.Key) => {
          const name = key.name
          if (name === 'return' || name === 'enter') {
            finish(() => resolvePromise(value))
            return
          }
          if (name === 'backspace') {
            value = [...value].slice(0, -1).join('')
            return
          }
          if (key.ctrl === true && (name === 'c' || name === 'd')) {
            finish(() => rejectPromise(new Error(cancelMessage)))
            return
          }
          if (str !== undefined && str !== '' && key.ctrl !== true && key.meta !== true)
            value += str
        }

        NodeReadline.emitKeypressEvents(stdin)
        stdout.write(prompt)
        stdin.on('keypress', onKeypress)
        stdin.setRawMode(true)
        stdin.resume()
      }),
    catch: cause =>
      new CliInputError({ message: cause instanceof Error ? cause.message : String(cause) }),
  })

export const readStdin = Effect.tryPromise({
  try: async () => {
    const reader = Bun.stdin.stream().getReader()
    const decoder = new TextDecoder()
    let raw = ''
    for (;;) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- stdin chunks must be decoded in arrival order
      const next = await reader.read()
      if (next.done) break
      raw += decoder.decode(next.value, { stream: true })
    }
    return raw + decoder.decode()
  },
  catch: cause =>
    new CliInputError({ message: cause instanceof Error ? cause.message : String(cause) }),
})

export const stripOneTrailingNewline = (raw: string) => {
  if (raw.endsWith('\r\n')) return raw.slice(0, -2)
  if (raw.endsWith('\n')) return raw.slice(0, -1)
  return raw
}

export const hiddenPromptsAvailable = canPromptHidden
