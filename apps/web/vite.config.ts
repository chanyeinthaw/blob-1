import tailwindcss from '@tailwindcss/vite'
import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite-plus'
import {
  DESKTOP_BRIDGE_VERSION,
  WEB_BUNDLE_MANIFEST_FILE,
  WEB_PROTOCOL_VERSION,
  type WebBundleManifest,
} from '../../packages/contracts/src/desktop.ts'
import { version as appVersion } from '../../packages/shared/src/version.ts'

const core = process.env.BLOB_CORE_URL ?? 'http://127.0.0.1:7878'

function collectFiles(rootDir: string, currentDir = rootDir): Array<string> {
  const results: Array<string> = []
  for (const entry of NodeFS.readdirSync(currentDir, { withFileTypes: true })) {
    const full = NodePath.join(currentDir, entry.name)
    if (entry.isDirectory()) {
      results.push(...collectFiles(rootDir, full))
    } else if (entry.isFile()) {
      const rel = NodePath.relative(rootDir, full).split(NodePath.sep).join('/')
      if (rel !== WEB_BUNDLE_MANIFEST_FILE) results.push(rel)
    }
  }
  return results
}

function webBundleManifestPlugin() {
  let outDir = 'dist'
  let rootDir = process.cwd()
  return {
    name: 'blob-web-bundle-manifest',
    apply: 'build' as const,
    configResolved(config: { readonly root: string; readonly build: { readonly outDir: string } }) {
      rootDir = config.root
      outDir = config.build.outDir
    },
    closeBundle() {
      const distDir = NodePath.resolve(rootDir, outDir)
      if (!NodeFS.existsSync(distDir)) return
      const paths = collectFiles(distDir).toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      const files = paths.map(relPath => {
        const bytes = NodeFS.readFileSync(NodePath.join(distDir, relPath))
        const sha256 = NodeCrypto.createHash('sha256').update(bytes).digest('hex')
        return { path: relPath, sha256 }
      })
      const version = process.env.BLOB_1_VERSION?.trim() || appVersion
      const summary = [
        version,
        String(WEB_PROTOCOL_VERSION),
        String(DESKTOP_BRIDGE_VERSION),
        ...files.map(file => `${file.path}:${file.sha256}`),
      ].join('\n')
      const hash = NodeCrypto.createHash('sha256').update(summary).digest('hex')
      const manifest: WebBundleManifest = {
        version,
        hash,
        protocolVersion: WEB_PROTOCOL_VERSION,
        minBridgeVersion: DESKTOP_BRIDGE_VERSION,
        files,
      }
      NodeFS.writeFileSync(
        NodePath.join(distDir, WEB_BUNDLE_MANIFEST_FILE),
        `${JSON.stringify(manifest, null, 2)}\n`,
      )
    },
  }
}

export default defineConfig({
  plugins: [tailwindcss(), webBundleManifestPlugin()],
  build: { license: { fileName: 'licenses.txt' } },
  resolve: {
    alias: { '~': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    proxy: {
      '/api': core,
      '/e/': core,
      '/secret/': core,
      '/reveal/': core,
      '/ws': { target: core.replace(/^http/, 'ws'), ws: true },
    },
  },
})
