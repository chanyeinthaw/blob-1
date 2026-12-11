import { Effect } from 'effect'
import { SecureRandom } from 'effect/crypto'

const MAX_NAMED_URL_CHARS = 160
const MAX_ENCODED_NAME_LEN = 80
const TOKEN_ALPHABET = '_-0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'

const textEncoder = new TextEncoder()

export const randomId = Effect.fnUntraced(
  function* (length: number) {
    const random = yield* SecureRandom.SecureRandom
    const bytes = yield* random.randomBytes(length)
    let id = ''
    for (const byte of bytes) id += TOKEN_ALPHABET.charAt(byte & 63)
    return id
  },
  effect => effect.pipe(Effect.provide(SecureRandom.layerWebCrypto)),
)

export const normalizeFilename = (raw: string | undefined) => {
  const trimmed = raw?.trim() ?? ''
  const base = trimmed === '' ? '' : (trimmed.split('/').findLast(segment => segment !== '') ?? '')
  const extensionIndex = base.lastIndexOf('.')
  const hasExtension = extensionIndex > 0 && extensionIndex < base.length - 1
  const rawStem = hasExtension ? base.slice(0, extensionIndex) : base
  const rawExtension = hasExtension ? base.slice(extensionIndex + 1) : ''
  const extension =
    [...rawExtension]
      .filter(character => /^[A-Za-z0-9]$/u.test(character))
      .slice(0, 12)
      .join('')
      .toLowerCase() || 'md'
  const cleanedStem = [...rawStem]
    .map(character => (/^[A-Za-z0-9._-]$/u.test(character) ? character : '-'))
    .join('')
  const trimmedStem = cleanedStem.replace(/^[.-]+/u, '').replace(/[.-]+$/u, '')
  const capped = [...trimmedStem]
    .slice(0, 60)
    .join('')
    .replace(/[.-]+$/u, '')
  const stem = capped === '' ? 'note' : capped
  return `${stem}.${extension}`
}

const percentEncodeSegment = (input: string) => {
  let output = ''
  for (const byte of textEncoder.encode(input)) {
    const alphanumeric =
      (byte >= 48 && byte <= 57) || (byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122)
    const unreserved = alphanumeric || byte === 45 || byte === 95 || byte === 46 || byte === 126
    output += unreserved
      ? String.fromCharCode(byte)
      : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
  }
  return output
}

export const formatPublicUrl = (
  baseUrl: string,
  routeBase: string,
  id: string,
  displayName: string,
) => {
  const short = `${baseUrl}${routeBase}/p/${id}`
  const encoded = percentEncodeSegment(displayName)
  if (encoded === '' || encoded.length > MAX_ENCODED_NAME_LEN) return short
  const named = `${short}/${encoded}`
  return [...named].length <= MAX_NAMED_URL_CHARS ? named : short
}

const validShareId = (id: string) =>
  id !== '' &&
  ![...id].some(
    character =>
      /\s/u.test(character) || character === '/' || character === '?' || character === '#',
  )

export const parseShareId = (raw: string) => {
  const trimmed = raw.trim()
  if (trimmed === '') return { ok: false, message: 'share id must not be empty' } as const
  if (validShareId(trimmed)) return { ok: true, id: trimmed } as const

  const queryOrFragment = trimmed.search(/[?#]/u)
  const path = queryOrFragment === -1 ? trimmed : trimmed.slice(0, queryOrFragment)
  const position = path.indexOf('/p/')
  if (position === -1) return { ok: false, message: 'invalid share id or /p/ URL' } as const
  const id = path.slice(position + 3).split('/')[0] ?? ''
  return validShareId(id)
    ? ({ ok: true, id } as const)
    : ({ ok: false, message: 'invalid share id or /p/ URL' } as const)
}

export const parseRelativeSegments = (raw: string) => {
  if (raw === '') return { ok: false, message: 'path must not be empty' } as const
  if (raw === '.' || raw.endsWith('/') || raw.endsWith('/.')) {
    return { ok: false, message: 'path must name a file, not a directory' } as const
  }
  if (raw.startsWith('/')) {
    return { ok: false, message: 'path must be relative to the workspace' } as const
  }

  const segments: Array<string> = []
  for (const segment of raw.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..')
      return { ok: false, message: 'path must stay inside the workspace' } as const
    if (segment.includes('\0'))
      return { ok: false, message: 'path must not contain null bytes' } as const
    segments.push(segment)
  }
  if (segments.length === 0) return { ok: false, message: 'path must name a file' } as const
  return { ok: true, segments } as const
}

export const sharedSnapshotName = (path: string) => {
  if (!path.startsWith('shares/')) return undefined
  const storedName = path.slice('shares/'.length)
  return storedName !== '' && !storedName.includes('/') ? storedName : undefined
}

export const snapshotDisplayName = (path: string, id: string) => {
  const storedName = sharedSnapshotName(path)
  if (storedName === undefined) return undefined
  const revisionPrefix = `${id}--rev-`
  if (storedName.startsWith(revisionPrefix)) {
    const rest = storedName.slice(revisionPrefix.length)
    const bytes = textEncoder.encode(rest)
    if (bytes.length > 9 && bytes[8] === 45) {
      let ascii = true
      for (const byte of bytes.slice(0, 8)) {
        if (byte > 127) ascii = false
      }
      if (ascii) return rest.slice(9)
    }
  }
  const legacyPrefix = `${id}-`
  return storedName.startsWith(legacyPrefix) ? storedName.slice(legacyPrefix.length) : undefined
}

const textPlainExtensions = new Set([
  'md',
  'markdown',
  'txt',
  'log',
  'toml',
  'yaml',
  'yml',
  'rs',
  'ts',
  'tsx',
  'py',
  'sh',
  'sql',
  'ini',
  'conf',
])

const extensionContentTypes: ReadonlyArray<readonly [ReadonlyArray<string>, string]> = [
  [['html', 'htm'], 'text/html; charset=utf-8'],
  [['css'], 'text/css; charset=utf-8'],
  [['js', 'mjs'], 'text/javascript; charset=utf-8'],
  [['json'], 'application/json; charset=utf-8'],
  [['csv'], 'text/csv; charset=utf-8'],
  [['xml'], 'application/xml; charset=utf-8'],
  [['svg'], 'image/svg+xml'],
  [['png'], 'image/png'],
  [['jpg', 'jpeg'], 'image/jpeg'],
  [['gif'], 'image/gif'],
  [['webp'], 'image/webp'],
  [['pdf'], 'application/pdf'],
]

export const contentTypeForPath = (path: string) => {
  const fileName = path.split('/').at(-1) ?? ''
  const extension = fileName.includes('.') ? (fileName.split('.').at(-1) ?? '').toLowerCase() : ''
  if (textPlainExtensions.has(extension)) return 'text/plain; charset=utf-8'
  return (
    extensionContentTypes.find(([extensions]) => extensions.includes(extension))?.[1] ??
    'application/octet-stream'
  )
}
