/* oxlint-disable eslint/complexity -- Recursive JSON redaction and token scanning are inherently branchy and operate on the validated JSON wire representation. */
/* oxlint-disable anti-slop/no-runtime-typeof -- MutableJson is a runtime union; recursion must branch on its representation. */
import type { Schema } from 'effect'

const TOKEN_LENGTH = 43
const isTokenByte = (byte: number) =>
  (byte >= 48 && byte <= 57) ||
  (byte >= 65 && byte <= 90) ||
  (byte >= 97 && byte <= 122) ||
  byte === 95 ||
  byte === 45

const tokenLength = (text: string) => {
  let length = 0
  while (length < text.length && isTokenByte(text.charCodeAt(length))) length += 1
  return length
}

const redactCapability = (text: string, urlPrefix: string | undefined, tokenPrefix: string) => {
  if ((urlPrefix === undefined || !text.includes(urlPrefix)) && !text.includes(tokenPrefix)) {
    return text
  }
  let out = ''
  let rest = text
  let previousIsToken = false
  while (rest.length > 0) {
    const urlIndex = urlPrefix === undefined ? -1 : rest.indexOf(urlPrefix)
    const tokenIndex = rest.indexOf(tokenPrefix)
    let position: number
    let isUrl: boolean
    if (urlIndex !== -1 && (tokenIndex === -1 || urlIndex <= tokenIndex)) {
      position = urlIndex
      isUrl = true
    } else if (tokenIndex !== -1) {
      position = tokenIndex
      isUrl = false
    } else {
      out += rest
      break
    }

    const boundaryOk = position > 0 ? !isTokenByte(rest.charCodeAt(position - 1)) : !previousIsToken
    if (isUrl) {
      const split = position + (urlPrefix ?? '').length
      out += rest.slice(0, split)
      const after = rest.slice(split)
      const length = tokenLength(after)
      if (length > 0) {
        out += '<redacted>'
        rest = after.slice(length)
      } else {
        rest = after
      }
      previousIsToken = false
    } else {
      out += rest.slice(0, position)
      const after = rest.slice(position + tokenPrefix.length)
      const length = tokenLength(after)
      if (boundaryOk && length === TOKEN_LENGTH) {
        out += '<redacted>'
        rest = after.slice(length)
        previousIsToken = false
      } else {
        out += tokenPrefix
        rest = after
        previousIsToken = true
      }
    }
  }
  return out
}
export const redactCallbackTokens = (text: string) =>
  redactCapability(redactCapability(text, '/hooks/cb/', 'cbk_'), undefined, 'sec_')

const uniqueKey = (base: string, reserved: ReadonlySet<string>) => {
  if (!reserved.has(base)) return base
  let n = 2
  while (reserved.has(`${base}#${n}`)) n += 1
  return `${base}#${n}`
}

// oxlint-disable-next-line anti-slop/no-return-type-annotations -- recursive JSON redaction requires a stable recursive type
const redactValue = (value: Schema.MutableJson): readonly [Schema.MutableJson, boolean] => {
  if (typeof value === 'string') {
    const redacted = redactCallbackTokens(value)
    return [redacted, redacted !== value]
  }
  if (Array.isArray(value)) {
    let changed = false
    const items = value.map(item => {
      const [redacted, itemChanged] = redactValue(item)
      changed = changed || itemChanged
      return redacted
    })
    return [items, changed]
  }
  if (value === null || typeof value !== 'object') return [value, false]

  let changed = false
  const entries = Object.entries(value)
  const reserved = new Set(
    entries.map(([key]) => key).filter(key => redactCallbackTokens(key) === key),
  )
  const object: Schema.MutableJsonObject = {}
  for (const [key, item] of entries) {
    const redactedKey = redactCallbackTokens(key)
    let finalKey = key
    if (redactedKey !== key) {
      changed = true
      finalKey = uniqueKey(redactedKey, reserved)
      reserved.add(finalKey)
    }
    const [redactedItem, itemChanged] = redactValue(item)
    changed = changed || itemChanged
    object[finalKey] = redactedItem
  }
  return [object, changed]
}
export const redactJsonValue = (value: Schema.MutableJson) => redactValue(value)[0]
