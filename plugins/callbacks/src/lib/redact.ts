/* oxlint-disable eslint/complexity -- This is a faithful port of Rust's JSON credential scanner. */

const TOKEN_LENGTH = 43
const REDACTED = '<redacted>'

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
        out += REDACTED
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
        out += REDACTED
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

const redactCallbackTokens = (text: string) =>
  redactCapability(redactCapability(text, '/hooks/cb/', 'cbk_'), undefined, 'sec_')

const startsWithCallbackCredential = (text: string) => {
  const after = text.startsWith('cbk_')
    ? text.slice(4)
    : text.startsWith('sec_')
      ? text.slice(4)
      : undefined
  return after !== undefined && tokenLength(after) === TOKEN_LENGTH
}

const isHexDigit = (byte: number) =>
  (byte >= 48 && byte <= 57) || (byte >= 65 && byte <= 70) || (byte >= 97 && byte <= 102)

const hexAt = (text: string, start: number) =>
  start + 4 <= text.length &&
  isHexDigit(text.charCodeAt(start)) &&
  isHexDigit(text.charCodeAt(start + 1)) &&
  isHexDigit(text.charCodeAt(start + 2)) &&
  isHexDigit(text.charCodeAt(start + 3))

const codePointWidth = (text: string, index: number) => {
  const codePoint = text.codePointAt(index)
  return codePoint !== undefined && codePoint > 0xffff ? 2 : 1
}

const replacement = '\uFFFD'

// oxlint-disable-next-line anti-slop/no-return-type-annotations -- recursion requires an explicit result type.
const lossyUnescapeJsonInner = (inner: string, peekCredentials: boolean): string => {
  let out = ''
  let index = 0
  while (index < inner.length) {
    if (inner.charCodeAt(index) === 92 && index + 1 < inner.length) {
      const escape = index + 1
      const escaped = inner.charCodeAt(escape)
      if (escaped === 34) {
        out += '"'
        index = escape + 1
      } else if (escaped === 92) {
        out += '\\'
        index = escape + 1
      } else if (escaped === 47) {
        out += '/'
        index = escape + 1
      } else if (escaped === 98) {
        out += '\b'
        index = escape + 1
      } else if (escaped === 102) {
        out += '\f'
        index = escape + 1
      } else if (escaped === 110) {
        out += '\n'
        index = escape + 1
      } else if (escaped === 114) {
        out += '\r'
        index = escape + 1
      } else if (escaped === 116) {
        out += '\t'
        index = escape + 1
      } else if (escaped === 117 && hexAt(inner, escape + 1)) {
        const code = Number.parseInt(inner.slice(escape + 1, escape + 5), 16)
        index = escape + 5
        if (
          code >= 0xd800 &&
          code <= 0xdbff &&
          index + 6 <= inner.length &&
          inner.slice(index, index + 2) === '\\u' &&
          hexAt(inner, index + 2)
        ) {
          const low = Number.parseInt(inner.slice(index + 2, index + 6), 16)
          if (low >= 0xdc00 && low <= 0xdfff) {
            out += String.fromCodePoint(0x10000 + ((code - 0xd800) << 10) + low - 0xdc00)
            index += 6
            continue
          }
        }
        out += code >= 0xd800 && code <= 0xdfff ? replacement : String.fromCharCode(code)
      } else {
        const startsCredential = peekCredentials
          ? (escaped === 99 || escaped === 115) &&
            startsWithCallbackCredential(
              lossyUnescapeJsonInner(inner.slice(escape, escape + 300), false),
            )
          : true
        if (startsCredential) {
          out += '\\'
          index = escape
        } else {
          out += replacement
          index = escape + codePointWidth(inner, escape)
        }
      }
    } else {
      const width = codePointWidth(inner, index)
      out += inner.slice(index, index + width)
      index += width
    }
  }
  return out
}

const redactMalformedJsonInner = (inner: string) => {
  const decoded = lossyUnescapeJsonInner(inner, true)
  const redacted = redactCallbackTokens(decoded)
  return { decoded, redacted: redacted === decoded ? undefined : redacted }
}

const hasLoneSurrogate = (text: string) => {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) index += 1
      else return true
    } else if (code >= 0xdc00 && code <= 0xdfff) return true
  }
  return false
}

const decodeLiteral = (literal: string, inner: string) => {
  try {
    const decoded: string = JSON.parse(literal)
    if (!hasLoneSurrogate(decoded)) {
      const redacted = redactCallbackTokens(decoded)
      return { decoded, redacted: redacted === decoded ? undefined : redacted }
    }
  } catch {}
  return redactMalformedJsonInner(inner)
}

interface LiteralSpan {
  readonly start: number
  readonly end: number
  readonly decoded: string
  readonly redacted: string | undefined
  readonly objectKey: number | undefined
  readonly terminated: boolean
}

const isAsciiWhitespace = (byte: number) =>
  byte === 9 || byte === 10 || byte === 12 || byte === 13 || byte === 32

const uniqueKey = (base: string, reserved: ReadonlySet<string>) => {
  if (!reserved.has(base)) return base
  let n = 2
  while (reserved.has(`${base}#${n}`)) n += 1
  return `${base}#${n}`
}

export const redactJsonStr = (raw: string) => {
  const spans: Array<LiteralSpan> = []
  const objectStack: Array<number> = []
  let nextObjectId = 0
  let index = 0

  while (index < raw.length) {
    const byte = raw.charCodeAt(index)
    if (byte === 123) {
      objectStack.push(nextObjectId)
      nextObjectId += 1
      index += 1
    } else if (byte === 125) {
      objectStack.pop()
      index += 1
    } else if (byte === 34) {
      const start = index
      index += 1
      let escaped = false
      while (index < raw.length) {
        const current = raw.charCodeAt(index)
        if (escaped) escaped = false
        else if (current === 92) escaped = true
        else if (current === 34) break
        index += 1
      }

      if (index < raw.length && raw.charCodeAt(index) === 34) {
        const end = index + 1
        const literal = raw.slice(start, end)
        const decoded = decodeLiteral(literal, raw.slice(start + 1, end - 1))
        let look = end
        while (look < raw.length && isAsciiWhitespace(raw.charCodeAt(look))) look += 1
        spans.push({
          start,
          end,
          decoded: decoded.decoded,
          redacted: decoded.redacted,
          objectKey:
            look < raw.length && raw.charCodeAt(look) === 58
              ? objectStack[objectStack.length - 1]
              : undefined,
          terminated: true,
        })
        index = end
      } else {
        const decoded = redactMalformedJsonInner(raw.slice(start + 1))
        spans.push({
          start,
          end: raw.length,
          decoded: decoded.decoded,
          redacted: decoded.redacted,
          objectKey: undefined,
          terminated: false,
        })
        break
      }
    } else {
      index += 1
    }
  }

  const reservedPerObject = Array.from({ length: nextObjectId }, () => new Set<string>())
  const assignedPerObject = Array.from({ length: nextObjectId }, () => new Map<string, string>())
  for (const span of spans) {
    if (span.redacted === undefined && span.objectKey !== undefined) {
      reservedPerObject[span.objectKey]?.add(span.decoded)
    }
  }

  let out = ''
  let cursor = 0
  let changed = false
  for (const span of spans) {
    const gap = raw.slice(cursor, span.start)
    const redactedGap = redactCallbackTokens(gap)
    changed ||= redactedGap !== gap
    out += redactedGap

    if (span.redacted === undefined) {
      out += raw.slice(span.start, span.end)
    } else {
      let redacted = span.redacted
      if (span.objectKey !== undefined) {
        const assigned = assignedPerObject[span.objectKey]
        const reserved = reservedPerObject[span.objectKey]
        if (assigned !== undefined && reserved !== undefined) {
          const existing = assigned.get(span.decoded)
          if (existing !== undefined) {
            redacted = existing
          } else {
            const chosen = uniqueKey(redacted, reserved)
            reserved.add(chosen)
            assigned.set(span.decoded, chosen)
            redacted = chosen
          }
        }
      }
      const encoded = JSON.stringify(redacted)
      out += span.terminated ? encoded : encoded.slice(0, -1)
      changed = true
    }
    cursor = span.end
  }

  const tail = raw.slice(cursor)
  const redactedTail = redactCallbackTokens(tail)
  changed ||= redactedTail !== tail
  out += redactedTail
  return changed ? out : raw
}
