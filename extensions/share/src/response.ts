import { Schema } from 'effect'

export const publication = Schema.Struct({
  name: Schema.String,
  data: Schema.String,
})

const htmlExtension = /\.html?$/i
const textExtension = /\.(txt|md|csv|json|log)$/i

const imageContentType = (name: string) => {
  const lower = name.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.avif')) return 'image/avif'
  if (lower.endsWith('.bmp')) return 'image/bmp'
  if (lower.endsWith('.ico')) return 'image/x-icon'
  return null
}

const mediaContentType = (name: string) => {
  const lower = name.toLowerCase()
  if (lower.endsWith('.mp3')) return 'audio/mpeg'
  if (lower.endsWith('.wav')) return 'audio/wav'
  if (lower.endsWith('.ogg')) return 'audio/ogg'
  if (lower.endsWith('.m4a')) return 'audio/mp4'
  if (lower.endsWith('.mp4')) return 'video/mp4'
  if (lower.endsWith('.webm')) return 'video/webm'
  return null
}

const contentType = (name: string) => {
  if (htmlExtension.test(name)) return 'text/html; charset=utf-8'
  if (textExtension.test(name)) return 'text/plain; charset=utf-8'
  if (/\.pdf$/i.test(name)) return 'application/pdf'
  return imageContentType(name) ?? mediaContentType(name)
}

const htmlCsp =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox"

const basicCsp = "default-src 'none'; sandbox"

export const publicationReply = (name: string, bytes: Uint8Array, head = false) => {
  const type = contentType(name)
  const inline = type !== null
  const isHtml = type === 'text/html; charset=utf-8'
  const headers = {
    'content-type': type ?? 'application/octet-stream',
    'content-disposition': (inline ? 'inline' : 'attachment') + '; filename="' + name + '"',
    'content-security-policy': isHtml ? htmlCsp : basicCsp,
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'cross-origin-resource-policy': 'same-origin',
    'cross-origin-opener-policy': 'same-origin',
    'permissions-policy': 'geolocation=(), microphone=(), camera=(), usb=(), payment=()',
    'x-frame-options': 'DENY',
  }
  return {
    status: 200,
    headers,
    body: head ? '' : bytes,
  }
}
