import * as NodeFSP from 'node:fs/promises'
import * as NodePath from 'node:path'
import * as NodeURL from 'node:url'

const repoRoot = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), '..')
const buildRoot = NodePath.join(repoRoot, 'dist')
const assetRoot = NodePath.join(buildRoot, 'build-agent-assets')
const embeddedRoot = NodePath.join(assetRoot, 'embedded')
const output = NodePath.join(buildRoot, 'blob-1')

const run = (cmd: ReadonlyArray<string>) => {
  const result = Bun.spawnSync({
    cmd: [...cmd],
    cwd: repoRoot,
    stdout: 'inherit',
    stderr: 'inherit',
  })
  if (result.exitCode !== 0) throw new Error(`${cmd.join(' ')} exited with ${result.exitCode}`)
}

const copyTree = async (source: string, target: string) => {
  await NodeFSP.mkdir(target, { recursive: true })
  const entries = await NodeFSP.readdir(source, { withFileTypes: true })
  await Promise.all(
    entries.map(async entry => {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') return
      const from = NodePath.join(source, entry.name)
      const to = NodePath.join(target, entry.name)
      if (entry.isDirectory()) await copyTree(from, to)
      else if (entry.isFile()) await NodeFSP.copyFile(from, to)
    }),
  )
}

const stageAssets = async () => {
  await NodeFSP.rm(assetRoot, { recursive: true, force: true })
  await NodeFSP.mkdir(assetRoot, { recursive: true })
  await NodeFSP.mkdir(embeddedRoot, { recursive: true })
  await NodeFSP.copyFile(
    NodePath.join(repoRoot, 'tsconfig.base.json'),
    NodePath.join(embeddedRoot, 'tsconfig.base.json'),
  )
  await NodeFSP.copyFile(
    NodePath.join(repoRoot, 'tsconfig.effect.json'),
    NodePath.join(embeddedRoot, 'tsconfig.effect.json'),
  )
  await copyTree(NodePath.join(repoRoot, 'apps/web/dist'), NodePath.join(embeddedRoot, 'web-dist'))
  await copyTree(
    NodePath.join(repoRoot, 'packages/plugin-template'),
    NodePath.join(embeddedRoot, 'packages/plugin-template'),
  )
  const pluginsSource = NodePath.join(repoRoot, 'plugins')
  const pluginsTarget = NodePath.join(embeddedRoot, 'plugins')
  await NodeFSP.mkdir(pluginsTarget, { recursive: true })
  const entries = await NodeFSP.readdir(pluginsSource, { withFileTypes: true })
  await Promise.all(
    entries.map(async entry => {
      if (!entry.isDirectory()) return
      await copyTree(
        NodePath.join(pluginsSource, entry.name),
        NodePath.join(pluginsTarget, entry.name),
      )
    }),
  )
}

const version = process.env.BLOB_1_VERSION ?? '0.0.0-dev'
if (!/^[0-9A-Za-z.-]+$/.test(version) || version.includes('..')) {
  throw new Error(`invalid BLOB_1_VERSION '${version}'`)
}

run(['pnpm', '--filter', '@blob-1/web', 'build'])
await stageAssets()
try {
  run([
    process.execPath,
    'build',
    '--compile',
    '--target=bun-linux-x64',
    '--define',
    `__BLOB_1_VERSION__=${JSON.stringify(version)}`,
    'apps/core/src/main.ts',
    '--asset',
    NodePath.relative(repoRoot, embeddedRoot),
    '--outfile',
    output,
  ])
} finally {
  await NodeFSP.rm(assetRoot, { recursive: true, force: true })
}
const stat = await NodeFSP.stat(output)
console.log(`${NodePath.relative(repoRoot, output)} (${(stat.size / 1024 / 1024).toFixed(1)} MiB)`)
