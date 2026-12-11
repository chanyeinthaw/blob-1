const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

export const encodeKeyFrame = (appKey: string) => {
  const key = textEncoder.encode(appKey)
  const frame = new Uint8Array(4 + key.length)
  new DataView(frame.buffer).setUint32(0, key.length, false)
  frame.set(key, 4)
  return frame
}

interface PipeReader {
  readonly reader: ReadableStreamDefaultReader<Uint8Array>
  buffered: Uint8Array | undefined
  offset: number
}

const take = (pipe: PipeReader, length: number) => {
  if (pipe.buffered === undefined) return undefined
  const available = pipe.buffered.length - pipe.offset
  const size = Math.min(available, length)
  const chunk = pipe.buffered.subarray(pipe.offset, pipe.offset + size)
  pipe.offset += size
  if (pipe.offset === pipe.buffered.length) {
    pipe.buffered = undefined
    pipe.offset = 0
  }
  return chunk
}

const readExactly = async (pipe: PipeReader, length: number) => {
  const bytes = new Uint8Array(length)
  let written = 0
  while (written < length) {
    const buffered = take(pipe, length - written)
    if (buffered !== undefined) {
      bytes.set(buffered, written)
      written += buffered.length
      continue
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- framed bytes must be concatenated in arrival order
    const next = await pipe.reader.read()
    if (next.done) return undefined
    pipe.buffered = next.value
    pipe.offset = 0
  }
  return bytes
}

export const readKeyFrame = async () => {
  const pipe: PipeReader = {
    reader: Bun.stdin.stream().getReader(),
    buffered: undefined,
    offset: 0,
  }
  const header = await readExactly(pipe, 4)
  if (header === undefined) return undefined
  const length = new DataView(header.buffer, header.byteOffset, header.byteLength).getUint32(
    0,
    false,
  )
  if (length === 0 || length > 1024 * 1024) return undefined
  const key = await readExactly(pipe, length)
  if (key === undefined) return undefined
  const closeWatcher = (async () => {
    // oxlint-disable-next-line eslint/no-await-in-loop -- stdin is drained until the launcher closes it
    while (!(await pipe.reader.read()).done) {}
    process.exit(0)
  })()
  void closeWatcher.catch(() => process.exit(1))
  return textDecoder.decode(key)
}
