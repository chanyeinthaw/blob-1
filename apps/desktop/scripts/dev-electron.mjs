import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import { createRequire } from 'node:module'
import * as NodeNet from 'node:net'
import * as NodePath from 'node:path'
import { fileURLToPath } from 'node:url'

const desktopDir = NodePath.resolve(NodePath.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = NodePath.resolve(desktopDir, '../..')
const require = createRequire(import.meta.url)
const electronPath = require('electron')

const devServerUrl = process.env.VITE_DEV_SERVER_URL?.trim() || 'http://127.0.0.1:5173'
const devUrl = new URL(devServerUrl)
const devPort = Number.parseInt(devUrl.port || '5173', 10)

function isPortOpen(host, port) {
  return new Promise(resolve => {
    const socket = NodeNet.createConnection({ host, port })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => {
      socket.destroy()
      resolve(false)
    })
  })
}

async function waitForFileAndPort(files, host, port) {
  const filesReady = files.every(file => NodeFS.existsSync(NodePath.join(desktopDir, file)))
  if (filesReady && (await isPortOpen(host, port))) return
  await new Promise(resolve => setTimeout(resolve, 150))
  return waitForFileAndPort(files, host, port)
}

const ownVite = !(await isPortOpen(devUrl.hostname, devPort))
const viteProc = ownVite
  ? NodeChildProcess.spawn('pnpm', ['--filter', '@blob-1/web', 'dev', '--port', String(devPort)], {
      cwd: repoRoot,
      stdio: 'inherit',
    })
  : null

const packProc = NodeChildProcess.spawn('pnpm', ['exec', 'vp', 'pack', '--watch'], {
  cwd: desktopDir,
  stdio: 'inherit',
})

await waitForFileAndPort(
  ['dist-electron/main.cjs', 'dist-electron/preload.cjs'],
  devUrl.hostname,
  devPort,
)

let appProc = null
let restartTimer = null
let shuttingDown = false

function spawnElectron() {
  if (shuttingDown) return
  const env = { ...process.env, VITE_DEV_SERVER_URL: devServerUrl }
  delete env.ELECTRON_RUN_AS_NODE
  const child = NodeChildProcess.spawn(electronPath, ['.'], {
    cwd: desktopDir,
    env,
    stdio: 'inherit',
  })
  appProc = child
  child.once('exit', () => {
    if (appProc === child) appProc = null
  })
}

function restartElectron() {
  if (shuttingDown) return
  clearTimeout(restartTimer)
  restartTimer = setTimeout(() => {
    if (appProc) {
      const prev = appProc
      appProc = null
      prev.once('exit', () => spawnElectron())
      prev.kill('SIGTERM')
    } else {
      spawnElectron()
    }
  }, 150)
}

const watcher = NodeFS.watch(
  NodePath.join(desktopDir, 'dist-electron'),
  { persistent: true },
  (_eventType, filename) => {
    if (filename === 'main.cjs' || filename === 'preload.cjs') {
      restartElectron()
    }
  },
)

function shutdown(code) {
  if (shuttingDown) return
  shuttingDown = true
  clearTimeout(restartTimer)
  watcher.close()
  appProc?.kill('SIGTERM')
  packProc.kill('SIGTERM')
  viteProc?.kill('SIGTERM')
  process.exit(code)
}

process.once('SIGINT', () => shutdown(130))
process.once('SIGTERM', () => shutdown(143))

spawnElectron()
