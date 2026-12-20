import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import { createRequire } from 'node:module'
import * as NodePath from 'node:path'
import { fileURLToPath } from 'node:url'

const desktopDir = NodePath.resolve(NodePath.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = NodePath.resolve(desktopDir, '../..')
const stageDir = NodePath.join(desktopDir, 'stage')
const releaseDir = NodePath.join(desktopDir, 'release')
const skipBuild = process.argv.includes('--skip-build')

const require = createRequire(import.meta.url)
const electronPkg = require('electron/package.json')
const version = process.env.BLOB_1_VERSION?.trim() || '0.0.0-dev'

function run(command, args, cwd, env = process.env) {
  const result = NodeChildProcess.spawnSync(command, args, {
    cwd,
    env,
    stdio: 'inherit',
  })
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

if (!skipBuild) {
  run('pnpm', ['--filter', '@blob-1/web', 'build'], repoRoot)
  run('pnpm', ['--filter', '@blob-1/desktop', 'build'], repoRoot)
}

NodeFS.rmSync(stageDir, { recursive: true, force: true })
NodeFS.rmSync(releaseDir, { recursive: true, force: true })
NodeFS.mkdirSync(stageDir, { recursive: true })

NodeFS.writeFileSync(
  NodePath.join(stageDir, 'package.json'),
  `${JSON.stringify(
    {
      name: 'blob-1-desktop',
      productName: 'Blob-1',
      version,
      description: 'Blob-1 desktop client',
      author: 'Blob-1',
      main: 'dist-electron/main.cjs',
    },
    null,
    2,
  )}\n`,
)

NodeFS.cpSync(
  NodePath.join(desktopDir, 'dist-electron'),
  NodePath.join(stageDir, 'dist-electron'),
  {
    recursive: true,
  },
)
NodeFS.cpSync(NodePath.join(repoRoot, 'apps/web/dist'), NodePath.join(stageDir, 'web'), {
  recursive: true,
})
NodeFS.copyFileSync(
  NodePath.join(repoRoot, 'apps/web/public/pwa-512.png'),
  NodePath.join(stageDir, 'icon.png'),
)
NodeFS.copyFileSync(
  NodePath.join(desktopDir, 'electron-builder.yml'),
  NodePath.join(stageDir, 'electron-builder.yml'),
)

const builderEnv = {
  ...process.env,
}
for (const key of [
  'CSC_IDENTITY_AUTO_DISCOVERY',
  'CSC_LINK',
  'CSC_KEY_PASSWORD',
  'CSC_NAME',
  'APPLE_ID',
  'APPLE_APP_SPECIFIC_PASSWORD',
  'APPLE_TEAM_ID',
]) {
  delete builderEnv[key]
}

run(
  'pnpm',
  [
    'exec',
    'electron-builder',
    '--projectDir',
    stageDir,
    '--config',
    NodePath.join(stageDir, 'electron-builder.yml'),
    `-c.electronVersion=${electronPkg.version}`,
    '--mac',
    'dmg',
    '--arm64',
    '--publish',
    'never',
  ],
  desktopDir,
  builderEnv,
)

const dmgs = NodeFS.readdirSync(releaseDir).filter(name => name.endsWith('.dmg'))
if (dmgs.length === 0) {
  throw new Error(`Expected a .dmg artifact in ${releaseDir}`)
}
for (const dmg of dmgs) {
  console.log(`Built macOS DMG: ${NodePath.join(releaseDir, dmg)}`)
}
