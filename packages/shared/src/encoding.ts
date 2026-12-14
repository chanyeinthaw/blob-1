import { Schema } from 'effect'

export const bytes = (s: string) => new TextEncoder().encode(s)
export const text = (b: Uint8Array) => new TextDecoder().decode(b)
export const json = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))
export const parse = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))
export const stringList = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.String)),
)

export const escape = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
export const clipBytes = (s: string, limit: number) => {
  const b = Buffer.from(s)
  let n = Math.min(limit, b.length)
  while (n > 0 && ((b[n] ?? 0) & 192) === 128) n--
  return b.subarray(0, n).toString()
}
