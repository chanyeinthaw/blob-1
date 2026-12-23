/** Writes the agent's tools for Blood: `bun verify/catalog.ts`. With `--check`, only compares. */
import { join } from 'node:path'
import { Tool } from 'effect/ai'
import { chatTools, skillTool, taskTools } from '../../packages/harness/src/catalog.ts'

/** Blood has no packaged extensions, so nothing to administer. */
const kept = taskTools.filter(t => t.name !== 'extension')
const describe = (t: any) => ({ name: t.name, description: Tool.getDescription(t) ?? '', parameters: Tool.getJsonSchema(t) })
const text = JSON.stringify({ chat: chatTools.map(describe), skill: describe(skillTool), task: kept.map(describe) }, null, 2) + '\n'
const file = join(import.meta.dir, '../packages/harness/tools.json')
if (process.argv.includes('--check')) {
  const same = (await Bun.file(file).text()) === text
  console.log(same ? 'catalog: tools.json is up to date' : 'catalog: tools.json is out of date, run bun verify/catalog.ts')
  process.exit(same ? 0 : 1)
}
await Bun.write(file, text)
