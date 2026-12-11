import * as NodeFSP from 'node:fs/promises'
import * as NodePath from 'node:path'
import * as NodeURL from 'node:url'

import { format } from 'vite-plus/fmt'

type Action = 'added' | 'updated' | 'removed'

interface Change {
  readonly action: Action
  readonly path: string
}

const templateServicePrefix = '@blob-1/plugin-template/'
const templateFiles = ['src/run.ts', 'scripts/sync-protocol.ts'] as const
const repoRoot = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), '..')
const templateDir = NodePath.join(repoRoot, 'packages', 'plugin-template')

const readText = (target: string) =>
  NodeFSP.readFile(target, 'utf8').then(
    text => text,
    () => undefined,
  )

const listFiles = async (directory: string, relative = '') => {
  const entries = await NodeFSP.readdir(NodePath.join(directory, relative), {
    withFileTypes: true,
  }).catch(() => [])
  const groups = await Promise.all(
    entries.map(async entry => {
      const child = relative === '' ? entry.name : `${relative}/${entry.name}`
      if (entry.isDirectory()) return listFiles(directory, child)
      return entry.isFile() ? [child] : []
    }),
  )
  return groups.flat()
}

const formatText = async (file: string, text: string) => {
  const result = await format(file, text, {
    semi: false,
    singleQuote: true,
    arrowParens: 'avoid',
    trailingComma: 'all',
    printWidth: 100,
  })
  if (result.errors.length > 0) {
    throw new Error(
      `cannot format ${file}: ${result.errors.map(error => error.message).join(', ')}`,
    )
  }
  return result.code
}

const render = (source: string, target: string, plugin: string) =>
  formatText(target, source.replaceAll(templateServicePrefix, `@blob-1/plugin-${plugin}/`))

const writeIfChanged = async (
  target: string,
  relative: string,
  previous: string | undefined,
  next: string,
) => {
  if (previous === next) return []
  await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true })
  await NodeFSP.writeFile(target, next)
  const action: Action = previous === undefined ? 'added' : 'updated'
  return [{ action, path: relative }]
}

const syncAgentDirectory = async (plugin: string) => {
  const sourceDir = NodePath.join(templateDir, 'src', 'agent')
  const targetDir = NodePath.join(repoRoot, 'plugins', plugin, 'src', 'agent')
  const sourceFiles = await listFiles(sourceDir)
  const targetFiles = await listFiles(targetDir)
  const sources = new Set(sourceFiles)

  const removed = await Promise.all(
    targetFiles
      .filter(file => !sources.has(file))
      .map(async file => {
        await NodeFSP.rm(NodePath.join(targetDir, file), { force: true })
        return { action: 'removed', path: `src/agent/${file}` } satisfies Change
      }),
  )
  const written = await Promise.all(
    sourceFiles.map(async file => {
      const target = NodePath.join(targetDir, file)
      const source = await NodeFSP.readFile(NodePath.join(sourceDir, file), 'utf8')
      const next = await render(source, target, plugin)
      return writeIfChanged(target, `src/agent/${file}`, await readText(target), next)
    }),
  )
  return [...written.flat(), ...removed]
}

const syncTemplateFile = async (plugin: string, file: string) => {
  const target = NodePath.join(repoRoot, 'plugins', plugin, file)
  const source = await readText(NodePath.join(templateDir, file))
  const previous = await readText(target)
  if (source === undefined) {
    if (previous === undefined) return []
    await NodeFSP.rm(target, { force: true })
    return [{ action: 'removed', path: file } satisfies Change]
  }
  return writeIfChanged(target, file, previous, await render(source, target, plugin))
}

const syncPlugin = async (plugin: string) => {
  const directory = await syncAgentDirectory(plugin)
  const files = await Promise.all(templateFiles.map(file => syncTemplateFile(plugin, file)))
  return [...directory, ...files.flat()].toSorted((left, right) =>
    left.path.localeCompare(right.path),
  )
}

const entries = await NodeFSP.readdir(NodePath.join(repoRoot, 'plugins'), { withFileTypes: true })
const available = entries.filter(entry => entry.isDirectory()).map(entry => entry.name)
const requested = process.argv.length > 2 ? process.argv.slice(2) : available
const unknown = requested.filter(plugin => !available.includes(plugin))
if (unknown.length > 0) throw new Error(`plugin folder does not exist: ${unknown.join(', ')}`)

const results = await Promise.all(
  requested.toSorted().map(async plugin => ({ plugin, changes: await syncPlugin(plugin) })),
)
for (const { plugin, changes } of results) {
  console.log(`${plugin}:`)
  if (changes.length === 0) console.log('  no changes')
  for (const change of changes) {
    const marker = change.action === 'added' ? '+' : change.action === 'removed' ? '-' : '~'
    console.log(`  ${marker} ${change.path}`)
  }
}
