import { Effect, FileSystem, Path, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import { MiniApp, type MiniAppSurface } from '@blob-1/contracts'
import { Settings, problem } from '../shared/services.ts'
import { safePath } from '../shared/archive.ts'

const page = Schema.Struct({
  title: Schema.optional(Schema.NonEmptyString),
  entry: Schema.NonEmptyString,
  icon: Schema.optional(Schema.NonEmptyString),
  iconBackground: MiniApp.fields.iconBackground,
})
const manifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.NonEmptyString,
      version: Schema.NonEmptyString,
      protocol: Schema.Literal(1),
      name: Schema.optional(Schema.NonEmptyString),
      ui: Schema.optional(page),
    }),
  ),
)
const directory = Effect.fn('MiniApps.directory')(function* (id: string) {
  if (!/^[a-z0-9-]{1,64}$/.test(id)) return yield* problem('Invalid extension ID')
  const path = yield* Path.Path
  return path.join((yield* Settings).dataDir, 'extensions', id)
})
export const readManifest = Effect.fn('MiniApps.manifest')(function* (id: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dir = yield* directory(id)
  const file = path.join(dir, 'manifest.json')
  if (!(yield* fs.exists(file))) return { dir, ui: undefined, name: undefined }
  const meta = yield* manifest(yield* fs.readFileString(file))
  if (meta.id !== id) return yield* problem('Extension manifest ID does not match ' + id)
  return { dir, ui: meta.ui, name: meta.name, version: meta.version }
})
const uiFile = Effect.fn('MiniApps.file')(function* (dir: string, name: string) {
  if (!safePath(name) || !name.startsWith('ui/') || name.includes('\\'))
    return yield* problem('Expected a file under ui/')
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.realPath(path.dirname(dir))
  const file = yield* fs.realPath(path.join(dir, name))
  if (!file.startsWith(path.join(root, path.basename(dir), 'ui') + path.sep))
    return yield* problem('File outside Mini App')
  if ((yield* fs.stat(file)).type !== 'File') return yield* problem('Expected a Mini App file')
  return file
})
const asset = Effect.fn('MiniApps.asset')(function* (dir: string, name: string) {
  const fs = yield* FileSystem.FileSystem
  const file = yield* uiFile(dir, name)
  const mime = Bun.file(file).type.split(';')[0]
  return 'data:' + mime + ';base64,' + Base64.encode(yield* fs.readFile(file))
})
export const miniApp = Effect.fn('MiniApps.describe')(function* (
  { ui, dir }: Effect.Success<ReturnType<typeof readManifest>>,
  name: string,
  icons = true,
) {
  if (!ui) return
  yield* uiFile(dir, ui.entry)
  const icon = icons && ui.icon ? yield* asset(dir, ui.icon) : undefined
  if (icon && !icon.startsWith('data:image/')) return yield* problem('Expected a Mini App image')
  return { title: ui.title ?? name, icon, iconBackground: ui.iconBackground }
})
export const appEntry = Effect.fn('MiniApps.entry')(function* (id: string) {
  const { ui, dir } = yield* readManifest(id)
  if (!ui) return yield* problem('Mini App unavailable: ' + id)
  return { item: ui, dir }
})
export const describeApp = Effect.fn('MiniApps.describeApp')(function* (
  ui: MiniAppSurface,
  name: string,
) {
  const { item } = yield* appEntry(ui.id)
  return { ...ui, title: item.title ?? name }
})

function rewrite(html: string, resolve: (url: string) => string) {
  const rewriter = new HTMLRewriter()
  for (const [tag, attr] of [
    ['script', 'src'],
    ['img', 'src'],
    ['link', 'href'],
  ] as const)
    rewriter.on(tag, {
      element(element) {
        const url = element.getAttribute(attr)
        if (url && !url.startsWith('data:')) element.setAttribute(attr, resolve(url))
      },
    })
  return rewriter.transform(html)
}
const assetPath = (entry: string, relative: string) => {
  const url = new URL(relative, 'https://app.invalid/' + entry.slice(3))
  if (url.origin !== 'https://app.invalid') throw new Error('Bundle Mini App assets locally')
  return 'ui' + decodeURIComponent(url.pathname)
}
export const appDocument = Effect.fn('MiniApps.document')(function* (id: string) {
  const { item, dir } = yield* appEntry(id)
  const fs = yield* FileSystem.FileSystem
  if (/\.m?js$/.test(item.entry)) {
    const src = yield* asset(dir, item.entry)
    return { html: '<div id="root"></div><script type="module" src="' + src + '"></script>' }
  }
  const html = yield* fs.readFileString(yield* uiFile(dir, item.entry))
  const urls = new Set<string>()
  rewrite(html, url => {
    urls.add(url)
    return url
  })
  const files = new Map<string, string>()
  for (const url of urls) {
    const name = yield* Effect.try({
      try: () => assetPath(item.entry, url),
      catch: e => problem(String(e)),
    })
    files.set(url, yield* asset(dir, name))
  }
  return { html: rewrite(html, url => files.get(url) ?? url) }
})
