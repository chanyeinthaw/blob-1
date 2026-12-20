import * as NodeChildProcess from 'node:child_process'
import { createRequire } from 'node:module'
import * as NodePath from 'node:path'
import { fileURLToPath } from 'node:url'

const desktopDir = NodePath.resolve(NodePath.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const electronPath = require('electron')

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const child = NodeChildProcess.spawn(electronPath, ['.'], {
  cwd: desktopDir,
  env,
  stdio: 'inherit',
})

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal)
    return
  }
  process.exit(code ?? 0)
})
