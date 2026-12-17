import { describe, expect, test } from 'bun:test'
import { publicationReply } from './response.ts'

describe('share publication responses', () => {
  test('renders HTML inline in a sandboxed document', () => {
    const reply = publicationReply('comparison.html', new TextEncoder().encode('<h1>Hello</h1>'))
    expect(reply.status).toBe(200)
    expect(reply.headers).toMatchObject({
      'content-type': 'text/html; charset=utf-8',
      'content-disposition': 'inline; filename="comparison.html"',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'cross-origin-resource-policy': 'same-origin',
    })
    expect(String(reply.headers['content-security-policy'])).toContain("default-src 'none'")
    expect(String(reply.headers['content-security-policy'])).toContain('sandbox')
    expect(String(reply.headers['content-security-policy'])).not.toContain('allow-same-origin')
    expect(String(reply.headers['content-security-policy'])).not.toContain('allow-scripts')
    expect(String(reply.headers['content-security-policy'])).not.toContain('allow-downloads')
  })

  test('opens Markdown and plain text inline as text', () => {
    for (const name of ['notes.md', 'readme.txt', 'data.csv', 'config.json', 'server.log']) {
      const reply = publicationReply(name, new TextEncoder().encode('# Notes'))
      expect(reply.status).toBe(200)
      expect(reply.headers).toMatchObject({
        'content-type': 'text/plain; charset=utf-8',
        'content-disposition': 'inline; filename="' + name + '"',
        'x-content-type-options': 'nosniff',
      })
    }
  })

  test('opens common browser-viewable images, audio, video, and PDF inline', () => {
    const expected = {
      'photo.png': 'image/png',
      'photo.jpg': 'image/jpeg',
      'photo.jpeg': 'image/jpeg',
      'photo.gif': 'image/gif',
      'photo.webp': 'image/webp',
      'photo.avif': 'image/avif',
      'photo.bmp': 'image/bmp',
      'icon.ico': 'image/x-icon',
      'report.pdf': 'application/pdf',
      'clip.mp3': 'audio/mpeg',
      'clip.wav': 'audio/wav',
      'clip.ogg': 'audio/ogg',
      'clip.m4a': 'audio/mp4',
      'movie.mp4': 'video/mp4',
      'movie.webm': 'video/webm',
    }
    for (const [name, mime] of Object.entries(expected)) {
      const reply = publicationReply(name, new Uint8Array([1, 2, 3]))
      expect(reply.status).toBe(200)
      expect(reply.headers).toMatchObject({
        'content-type': mime,
        'content-disposition': 'inline; filename="' + name + '"',
        'x-content-type-options': 'nosniff',
      })
    }
  })

  test('lets browsers download arbitrary and active non-HTML files normally', () => {
    for (const name of [
      'payload.zip',
      'archive.bin',
      'model.unknown',
      'vector.svg',
      'page.xhtml',
    ]) {
      const reply = publicationReply(name, new Uint8Array([1, 2, 3]))
      expect(reply.status).toBe(200)
      expect(reply.headers).toMatchObject({
        'content-type': 'application/octet-stream',
        'content-disposition': 'attachment; filename="' + name + '"',
        'x-content-type-options': 'nosniff',
      })
      expect(reply.headers['content-security-policy']).toBe("default-src 'none'; sandbox")
      expect(reply.body instanceof Uint8Array).toBe(true)
    }
  })

  test('opens uppercase and htm names with matching types', () => {
    const html = publicationReply('PAGE.HTML', new TextEncoder().encode('<h1>Hello</h1>'))
    expect(html.headers).toMatchObject({ 'content-type': 'text/html; charset=utf-8' })
    const htm = publicationReply('page.htm', new TextEncoder().encode('<h1>Hello</h1>'))
    expect(htm.headers).toMatchObject({
      'content-type': 'text/html; charset=utf-8',
      'content-disposition': 'inline; filename="page.htm"',
    })
    const notes = publicationReply('NOTES.MD', new TextEncoder().encode('# Notes'))
    expect(notes.headers).toMatchObject({ 'content-type': 'text/plain; charset=utf-8' })
  })

  test('returns an empty body for HEAD while preserving headers', () => {
    const html = publicationReply('page.html', new TextEncoder().encode('<h1>Hello</h1>'), true)
    expect(html.body).toBe('')
    expect(html.headers).toMatchObject({ 'content-type': 'text/html; charset=utf-8' })
    const binary = publicationReply('archive.bin', new Uint8Array([1]), true)
    expect(binary.body).toBe('')
    expect(binary.headers).toMatchObject({
      'content-type': 'application/octet-stream',
      'content-disposition': 'attachment; filename="archive.bin"',
    })
  })
})
