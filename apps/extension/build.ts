/** Builds the extension into `dist`, and zips it to where the web app offers it. `BLOB_1_VERSION` sets its version. */
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { crc32, deflateRawSync } from 'node:zlib'
import { build } from 'vite'

const here = import.meta.dirname
const dist = `${here}/dist`
const version = process.env.BLOB_1_VERSION ?? '0.0.0'

/** What runs beside a page has to be a plain script. The others may be modules. */
const bundle = (name: string, entry: string, format: 'iife' | 'es') =>
  build({
    configFile: false,
    root: here,
    logLevel: 'warn',
    publicDir: false,
    build: {
      outDir: dist,
      emptyOutDir: false,
      target: 'chrome116',
      lib: {
        entry: `${here}/src/${entry}`,
        formats: [format],
        name: 'blob',
        fileName: () => `${name}.js`,
      },
    },
  })

const slack = ['https://app.slack.com/*']

const manifest = {
  manifest_version: 3,
  name: 'Blob-1',
  // Chrome takes numbers only.
  version: version.split('-')[0],
  version_name: version,
  minimum_chrome_version: '116',
  icons: { 16: 'icon-16.png', 48: 'icon-48.png', 128: 'icon-128.png' },
  action: { default_popup: 'popup.html' },
  background: { service_worker: 'background.js', type: 'module' },
  permissions: ['alarms', 'storage', 'unlimitedStorage'],
  host_permissions: slack,
  content_scripts: [
    { matches: slack, js: ['relay.js'], run_at: 'document_start' },
    { matches: slack, js: ['slack.js'], run_at: 'document_start', world: 'MAIN' },
  ],
}

/** A zip of `files`, the same each time for the same content. */
function zip(files: ReadonlyArray<readonly [string, Buffer]>): Buffer {
  const parts: Array<Buffer> = []
  const index: Array<Buffer> = []
  let at = 0
  for (const [name, data] of files) {
    const packed = deflateRawSync(data)
    const about = Buffer.alloc(26)
    about.writeUInt16LE(20, 0)
    about.writeUInt16LE(0x800, 2)
    about.writeUInt16LE(8, 4)
    // The first day a zip can name.
    about.writeUInt32LE(0x00210000, 6)
    about.writeUInt32LE(crc32(data), 10)
    about.writeUInt32LE(packed.length, 14)
    about.writeUInt32LE(data.length, 18)
    about.writeUInt16LE(Buffer.byteLength(name), 22)
    const label = Buffer.from(name)
    parts.push(Buffer.from('PK\x03\x04'), about, label, packed)
    const tail = Buffer.alloc(14)
    tail.writeUInt32LE(at, 10)
    index.push(Buffer.from('PK\x01\x02\x14\x00'), about, tail, label)
    at += 30 + label.length + packed.length
  }
  const list = Buffer.concat(index)
  const end = Buffer.alloc(18)
  end.writeUInt16LE(files.length, 4)
  end.writeUInt16LE(files.length, 6)
  end.writeUInt32LE(list.length, 8)
  end.writeUInt32LE(at, 12)
  return Buffer.concat([...parts, list, Buffer.from('PK\x05\x06'), end])
}

await rm(dist, { recursive: true, force: true })
await mkdir(dist, { recursive: true })
await Promise.all([
  bundle('background', 'background.ts', 'es'),
  bundle('popup', 'popup/popup.ts', 'es'),
  bundle('relay', 'relay.ts', 'iife'),
])
// The same listener that the server's browser runs, which says here what `relay.ts` carries on.
const listener = await readFile(`${here}/../../packages/bridge/src/slack.js`, 'utf8')
const say =
  "window.blobTell = text => window.postMessage({ from: 'blob-1', text }, window.location.origin)\n"
await writeFile(`${dist}/slack.js`, say + listener)
await cp(`${here}/public`, dist, { recursive: true })
await cp(`${here}/src/popup/popup.html`, `${dist}/popup.html`)
await cp(`${here}/src/popup/popup.css`, `${dist}/popup.css`)
await writeFile(`${dist}/manifest.json`, `${JSON.stringify(manifest, null, 2)}\n`)

const names = (await readdir(dist)).toSorted()
const files = await Promise.all(
  names.map(async name => [`blob-1-extension/${name}`, await readFile(`${dist}/${name}`)] as const),
)
await writeFile(`${here}/../web/public/extension.zip`, zip(files))
