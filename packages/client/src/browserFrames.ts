import { BrowserFrameHeader } from '@blob-1/contracts'
import { Schema } from 'effect'

import type { BrowserFrame } from './api.ts'

const decodeBrowserFrameHeader = Schema.decodeUnknownSync(BrowserFrameHeader)
const textDecoder = new TextDecoder()
const textEncoder = new TextEncoder()

/** Parses `[u32 BE header length][header JSON][JPEG]`, returning null on malformed input. */
export const parseBrowserFrame = (data: ArrayBuffer): BrowserFrame | null => {
  if (data.byteLength < 4) return null
  const headerLength = new DataView(data).getUint32(0, false)
  const headerEnd = 4 + headerLength
  if (headerEnd > data.byteLength) return null
  try {
    const header = decodeBrowserFrameHeader(
      JSON.parse(textDecoder.decode(data.slice(4, headerEnd))),
    )
    return { ...header, jpeg: data.slice(headerEnd) }
  } catch {
    return null
  }
}

/** Encodes one live frame in the WebSocket binary format. */
export const encodeBrowserFrame = (header: BrowserFrameHeader, jpeg: ArrayBuffer): ArrayBuffer => {
  const headerBytes = textEncoder.encode(JSON.stringify(header))
  const frame = new ArrayBuffer(4 + headerBytes.byteLength + jpeg.byteLength)
  const bytes = new Uint8Array(frame)
  new DataView(frame).setUint32(0, headerBytes.byteLength, false)
  bytes.set(headerBytes, 4)
  bytes.set(new Uint8Array(jpeg), 4 + headerBytes.byteLength)
  return frame
}
