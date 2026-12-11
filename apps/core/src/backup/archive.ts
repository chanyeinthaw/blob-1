import { Effect } from 'effect'
import { Digest } from 'effect/crypto'
import { Schema } from 'effect'

const TAR_BLOCK = 512
const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

export interface TarFileInput {
  readonly path: string
  readonly contents: Uint8Array
  readonly mode?: number
  readonly mtime?: number
}

type UnpackedTarEntry =
  | Readonly<{ type: 'file'; path: string; contents: Uint8Array }>
  | Readonly<{ type: 'directory'; path: string }>

export const BackupDatabaseManifest = Schema.Struct({
  path: Schema.String,
  sha256: Schema.String,
  size: Schema.Natural,
})
export type BackupDatabaseManifest = typeof BackupDatabaseManifest.Type

export const BackupManifest = Schema.Struct({
  version: Schema.Natural,
  created_at: Schema.Natural,
  app_version: Schema.String,
  databases: Schema.Array(BackupDatabaseManifest),
})
export type BackupManifest = typeof BackupManifest.Type

class ArchiveError extends Schema.TaggedError<ArchiveError, { readonly brand: unique symbol }>()(
  'ArchiveError',
  { message: Schema.String },
) {}

export const sha256Hex = Effect.fnUntraced(function* (bytes: Uint8Array) {
  const digest = yield* Digest.Digest
  return yield* digest.digestHex(Digest.sha256, bytes)
})

const writeOctal = (header: Uint8Array, offset: number, width: number, value: number) => {
  const text = value.toString(8).padStart(width - 1, '0')
  if (text.length >= width) throw new Error(`tar numeric field is too large: ${value}`)
  header.set(textEncoder.encode(text), offset)
}

const validateTarName = (path: string) => {
  if (path.length === 0 || path.includes('\\') || path.includes('\0')) {
    throw new Error(`unsafe tar path: ${JSON.stringify(path)}`)
  }
  const bytes = textEncoder.encode(path)
  if (bytes.length >= 100) throw new Error(`tar path is too long: ${path}`)
  return bytes
}

const tarHeader = (entry: TarFileInput) => {
  const name = validateTarName(entry.path)
  const header = new Uint8Array(TAR_BLOCK)
  header.set(name, 0)
  writeOctal(header, 100, 8, entry.mode ?? 0o600)
  writeOctal(header, 108, 8, 0)
  writeOctal(header, 116, 8, 0)
  writeOctal(header, 124, 12, entry.contents.length)
  writeOctal(header, 136, 12, entry.mtime ?? 0)
  header[156] = 48
  header.set(textEncoder.encode('ustar\0'), 257)
  header.set(textEncoder.encode('00'), 263)

  let checksum = 0
  for (let index = 0; index < TAR_BLOCK; index += 1) {
    checksum += index >= 148 && index < 156 ? 32 : (header[index] ?? 0)
  }
  const checksumText = checksum.toString(8).padStart(6, '0')
  header.set(textEncoder.encode(checksumText), 148)
  header[154] = 0
  header[155] = 32
  return header
}

const packTar = (entries: ReadonlyArray<TarFileInput>) => {
  const blocks: Array<Uint8Array> = []
  let size = TAR_BLOCK * 2
  for (const entry of entries) {
    const contents = entry.contents
    const padding = (TAR_BLOCK - (contents.length % TAR_BLOCK)) % TAR_BLOCK
    size += TAR_BLOCK + contents.length + padding
    blocks.push(tarHeader(entry), contents)
    if (padding > 0) blocks.push(new Uint8Array(padding))
  }
  blocks.push(new Uint8Array(TAR_BLOCK * 2))

  const tar = new Uint8Array(size)
  let offset = 0
  for (const block of blocks) {
    tar.set(block, offset)
    offset += block.length
  }
  return tar
}

const blobBytes = (bytes: Uint8Array) => {
  const copy = new Uint8Array(bytes.length)
  copy.set(bytes)
  return copy.buffer
}

const gzip = (bytes: Uint8Array) =>
  Effect.tryPromise({
    try: async () => {
      const stream = new Blob([blobBytes(bytes)])
        .stream()
        .pipeThrough(new CompressionStream('gzip'))
      return new Uint8Array(await new Response(stream).arrayBuffer())
    },
    catch: error =>
      new ArchiveError({ message: error instanceof Error ? error.message : String(error) }),
  })

const gunzip = (bytes: Uint8Array) =>
  Effect.tryPromise({
    try: async () => {
      const stream = new Blob([blobBytes(bytes)])
        .stream()
        .pipeThrough(new DecompressionStream('gzip'))
      return new Uint8Array(await new Response(stream).arrayBuffer())
    },
    catch: error =>
      new ArchiveError({ message: error instanceof Error ? error.message : String(error) }),
  })

export const packTarGz = (entries: ReadonlyArray<TarFileInput>) =>
  Effect.try({
    try: () => packTar(entries),
    catch: error =>
      new ArchiveError({ message: error instanceof Error ? error.message : String(error) }),
  }).pipe(Effect.andThen(gzip))

const readOctal = (bytes: Uint8Array, offset: number, width: number) => {
  let end = offset
  while (end < offset + width && bytes[end] !== 0) end += 1
  const text = textDecoder.decode(bytes.subarray(offset, end)).trim()
  if (text === '') return 0
  if (!/^[0-7]+$/u.test(text)) throw new Error('invalid tar numeric field')
  const value = Number.parseInt(text, 8)
  if (!Number.isSafeInteger(value)) throw new Error('tar numeric field is too large')
  return value
}

const tarChecksum = (header: Uint8Array) => {
  let checksum = 0
  for (let index = 0; index < TAR_BLOCK; index += 1) {
    checksum += index >= 148 && index < 156 ? 32 : (header[index] ?? 0)
  }
  return checksum
}

const zeroes = (bytes: Uint8Array) => bytes.every(byte => byte === 0)

const archivePath = (raw: string) => {
  if (raw.includes('\\') || raw.includes('\0')) {
    throw new Error(`unsafe path in backup archive: ${JSON.stringify(raw)}`)
  }
  const parts: Array<string> = []
  for (const part of raw.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') throw new Error(`unsafe path in backup archive: ${JSON.stringify(raw)}`)
    parts.push(part)
  }
  if (parts.length === 0) throw new Error('empty path in backup archive')
  return parts.join('/')
}

interface TarEntryHeader {
  readonly path: string
  readonly typeflag: number
  readonly size: number
  readonly padded: number
  readonly contentsStart: number
}

const parseEntryHeader = (tar: Uint8Array, offset: number) => {
  const header = tar.subarray(offset, offset + TAR_BLOCK)
  if (readOctal(header, 148, 8) !== tarChecksum(header)) {
    throw new Error('invalid tar checksum in backup archive')
  }
  const size = readOctal(header, 124, 12)
  const padded = Math.ceil(size / TAR_BLOCK) * TAR_BLOCK
  const contentsStart = offset + TAR_BLOCK
  if (contentsStart + size > tar.length || contentsStart + padded > tar.length) {
    throw new Error('truncated file data in backup archive')
  }
  const nameEnd = header.indexOf(0, 0)
  if (nameEnd < 0 || nameEnd >= 100) throw new Error('invalid tar path in backup archive')
  const rawName = textDecoder.decode(header.subarray(0, nameEnd))
  return {
    path: archivePath(rawName),
    typeflag: header[156] ?? 0,
    size,
    padded,
    contentsStart,
  } satisfies TarEntryHeader
}

const unpackTar = (tar: Uint8Array) => {
  const entries: Array<UnpackedTarEntry> = []
  let offset = 0
  let ended = false

  while (offset + TAR_BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + TAR_BLOCK)
    if (zeroes(header)) {
      if (!zeroes(tar.subarray(offset))) throw new Error('trailing data in backup archive')
      ended = true
      break
    }
    const entry = parseEntryHeader(tar, offset)
    if (entry.typeflag === 0 || entry.typeflag === 48) {
      entries.push({
        type: 'file',
        path: entry.path,
        contents: tar.slice(entry.contentsStart, entry.contentsStart + entry.size),
      })
    } else if (entry.typeflag === 53) {
      entries.push({ type: 'directory', path: entry.path })
    } else {
      throw new Error(`backup archive contains a non-file entry (type ${entry.typeflag})`)
    }
    offset = entry.contentsStart + entry.padded
  }

  if (!ended) throw new Error('backup archive is missing its tar end marker')
  return entries
}

export const unpackTarGz = (bytes: Uint8Array) =>
  gunzip(bytes).pipe(
    Effect.andThen(tar =>
      Effect.try({
        try: () => unpackTar(tar),
        catch: error =>
          new ArchiveError({ message: error instanceof Error ? error.message : String(error) }),
      }),
    ),
  )
