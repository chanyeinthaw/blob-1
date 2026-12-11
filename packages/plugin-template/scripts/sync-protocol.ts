import * as NodeFSP from 'node:fs/promises'
import * as NodePath from 'node:path'
import * as NodeURL from 'node:url'

const scriptsDir = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url))
const templateDir = NodePath.resolve(scriptsDir, '..')
const repoRoot = NodePath.resolve(templateDir, '..', '..')
const sourceDir = NodePath.join(repoRoot, 'packages', 'plugin-protocol', 'src')
const targetDir = NodePath.join(templateDir, 'src', 'agent', 'protocol')

const entries = await NodeFSP.readdir(sourceDir, { withFileTypes: true })
const files = entries
  .filter(entry => entry.isFile() && entry.name.endsWith('.ts'))
  .map(entry => entry.name)
  .toSorted()

await NodeFSP.rm(targetDir, { recursive: true, force: true })
await NodeFSP.mkdir(targetDir, { recursive: true })
await Promise.all(
  files.map(file =>
    NodeFSP.copyFile(NodePath.join(sourceDir, file), NodePath.join(targetDir, file)),
  ),
)

console.log(`Copied ${files.length} protocol files to ${targetDir}`)
