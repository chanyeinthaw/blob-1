import { request } from '@blob-1/client/api'
import { builtins, type ExtensionItem, type Surface } from '@blob-1/contracts'
import { useAtomRefresh, useAtomSet, useAtomValue } from '@effect/atom-react'
import { Minus, Search } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { ConfirmDialog } from '~/components/ConfirmDialog'
import { Button } from '~/components/ui/button'
import { AsyncResult } from 'effect/reactivity'
import { useChangeRefresh } from '~/lib/useBackgroundRefresh'
import { Input } from '~/components/ui/input'
import { extensionsPageAtom } from '~/features/extensions/extensionsState'
import { AppRuntime } from '~/lib/runtime'
import { AppIcon } from './AppIcon'
import { catalog, panelsAtom, surfaceInfo, useWorkspace } from './workspaceState'

interface Tile {
  label: string
  subtitle: string
  keywords: string
  iconBackground?: string | undefined
  extension?: string
  icon?: string | undefined
  ui: Surface
  message?: number
}
const subtitles = {
  Launchpad: 'All apps',
  Providers: 'Model providers and keys',
  ModelCatalog: 'Enable and choose models',
  ModelRoles: 'Models for each role',
  General: 'Instructions, timezone and usage',
  Schedules: 'Reminders and recurring jobs',
  Skills: 'What the agent knows how to do',
  Secrets: 'Stored keys and passwords',
  Extensions: 'Running tasks and extensions',
  MCP: 'Connected MCP servers',
  Backups: 'Snapshots and restore',
} satisfies Record<(typeof builtins)[number], string>
const system: Tile[] = builtins
  .filter(component => component !== 'ModelRoles' && component !== 'Launchpad')
  .map(component => {
    const [label] = catalog[component]
    return { label, subtitle: subtitles[component], keywords: component, ui: { component } }
  })
function tileFor(ext: ExtensionItem): Tile {
  const base = { keywords: ext.name + ' ' + ext.id, extension: ext.id, subtitle: 'Extension' }
  if (ext.enabled && ext.app) {
    const { title, icon, iconBackground } = ext.app
    return {
      ...base,
      subtitle: 'Mini App',
      label: title,
      icon,
      iconBackground,
      ui: { component: 'MiniApp', id: ext.id, title },
    }
  }
  if (ext.enabled && ext.chatWindow) {
    const { title, message } = ext.chatWindow
    return {
      ...base,
      label: title,
      message,
      ui: { component: 'OpenUI', title, storage: ext.id, display: 'tab' },
    }
  }
  return { ...base, label: ext.name, ui: { component: 'Extensions', extension: ext.id } }
}
const removeExtension = AppRuntime.fn((id: string) => request('extensions.remove', { id }))
export function Launchpad() {
  const result = useAtomValue(extensionsPageAtom)
  const refresh = useAtomRefresh(extensionsPageAtom)
  useChangeRefresh('extensions', refresh)
  const extensions = AsyncResult.isSuccess(result) ? result.value.extensions : []
  const error = AsyncResult.isFailure(result)
  const { open } = useWorkspace()
  const [editing, setEditing] = useState(false)
  const [query, setQuery] = useState('')
  const remove = useAtomSet(removeExtension, { mode: 'promise' })
  const removeApp = (id: string) => {
    void remove(id).catch(() => toast.error('Could not remove ' + id))
  }
  const matches = (t: Tile) =>
    (t.label + ' ' + t.keywords).toLowerCase().includes(query.trim().toLowerCase())
  const apps = extensions.map(tileFor).filter(matches)
  const tools = system.filter(matches)
  const first = apps[0] ?? tools[0]
  const launch = ({ ui, message = 0 }: Tile) => {
    open(ui, message)
  }
  const tiles = [...apps, ...tools]
  return (
    <div className="flex min-h-0 flex-1 flex-col @container">
      <h1 className="px-5 pt-6 text-3xl font-semibold tracking-tight @lg:hidden">Apps</h1>
      <div className="relative mx-5 mt-4 mb-2 shrink-0 @lg:mx-auto @lg:mt-9 @lg:mb-5 @lg:w-[min(360px,85%)]">
        <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          type="search"
          placeholder="Search apps"
          aria-label="Search apps"
          className="h-10 pl-10 md:h-10"
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && first && !e.nativeEvent.isComposing) launch(first)
          }}
        />
      </div>
      <div className="min-h-0 overflow-y-auto overscroll-contain px-5 py-4 scrollbar-gutter-both @lg:px-7">
        {error && (
          <p role="alert" className="mb-4 text-center text-destructive">
            Couldn’t load extensions.
          </p>
        )}
        {!first && <p className="py-10 text-center text-muted-foreground">No results</p>}
        <AppList tiles={tiles} editing={editing} launch={launch} remove={removeApp} />
        <div className="mx-auto hidden max-w-5xl grid-cols-3 content-start gap-x-1 gap-y-6 @lg:grid @lg:grid-cols-4 @2xl:grid-cols-5 @4xl:grid-cols-6">
          {tiles.map(tile => (
            <AppTile
              key={tile.extension ? 'app:' + tile.extension : tile.ui.component}
              tile={tile}
              editing={editing}
              launch={launch}
              remove={removeApp}
            />
          ))}
        </div>
      </div>
      <footer className="mt-auto flex shrink-0 justify-end empty:hidden px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-7">
        {extensions.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={editing}
            onClick={() => setEditing(!editing)}
          >
            {editing ? 'Finish editing' : 'Edit'}
          </Button>
        )}
      </footer>
    </div>
  )
}
interface AppTileProps {
  readonly tile: Tile
  readonly editing: boolean
  readonly remove: (id: string) => void
  readonly launch: (tile: Tile) => void
}
function AppTile({ tile, editing, remove, launch }: AppTileProps) {
  const { extension } = tile
  return (
    <div className="relative min-w-0">
      <button
        type="button"
        onClick={() => launch(tile)}
        className="group flex w-full flex-col items-center gap-2 rounded-xl p-2 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
      >
        <AppIcon ui={tile.ui} icon={tile.icon} iconBackground={tile.iconBackground} />
        <span className="max-w-full text-center text-xs font-medium wrap-anywhere">
          {tile.label}
        </span>
      </button>
      {editing && extension && (
        <ConfirmDialog
          title={'Remove ' + extension + '?'}
          detail="Removes this extension, its Mini App and its private KV store. Files and shared App KV stay on disk."
          confirmLabel="Remove"
          confirmVariant="destructive"
          onConfirm={() => remove(extension)}
          trigger={
            <Button
              variant="outline"
              size="icon-xs"
              className="absolute top-0 left-[calc(50%-40px)] bg-background shadow-sm"
              aria-label={'Remove ' + extension}
            >
              <Minus />
            </Button>
          }
        />
      )}
    </div>
  )
}

interface AppListProps {
  readonly tiles: readonly Tile[]
  readonly editing: boolean
  readonly launch: (tile: Tile) => void
  readonly remove: (id: string) => void
}
/** The narrow launcher: open apps first, then every app as a row with an Open button. */
function AppList({ tiles, editing, launch, remove }: AppListProps) {
  const panels = useAtomValue(panelsAtom)
  const { apply } = useWorkspace()
  const opened = panels.filter(panel => panel.ui.component !== 'Launchpad')
  return (
    <div className="flex flex-col gap-6 @lg:hidden">
      {opened.length > 0 && (
        <section>
          <h2 className="mb-1 text-lg font-semibold">Open now</h2>
          <ul>
            {opened.map(panel => (
              <li key={panel.id} className="flex items-center gap-3 py-2">
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  onClick={() => apply({ action: 'focus', id: panel.id })}
                >
                  <AppIcon ui={panel.ui} />
                  <span className="truncate text-base font-medium">
                    {surfaceInfo(panel.ui).label}
                  </span>
                </button>
                <Button
                  variant="secondary"
                  className="h-9 rounded-full px-4"
                  onClick={() => apply({ action: 'close', id: panel.id })}
                >
                  Close
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section>
        <h2 className="mb-1 text-lg font-semibold">All apps</h2>
        <ul>
          {tiles.map(tile => {
            const { extension } = tile
            return (
              <li
                key={extension ? 'app:' + extension : tile.ui.component}
                className="flex items-center gap-3 py-2"
              >
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  onClick={() => launch(tile)}
                >
                  <AppIcon ui={tile.ui} icon={tile.icon} iconBackground={tile.iconBackground} />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-base font-medium">{tile.label}</span>
                    {tile.subtitle && (
                      <span className="truncate text-sm text-muted-foreground">
                        {tile.subtitle}
                      </span>
                    )}
                  </span>
                </button>
                {editing && extension ? (
                  <ConfirmDialog
                    title={'Remove ' + extension + '?'}
                    detail="Removes this extension, its Mini App and its private KV store. Files and shared App KV stay on disk."
                    confirmLabel="Remove"
                    confirmVariant="destructive"
                    onConfirm={() => remove(extension)}
                    trigger={
                      <Button variant="destructive" className="h-9 rounded-full px-4">
                        Remove
                      </Button>
                    }
                  />
                ) : (
                  <Button
                    variant="secondary"
                    className="h-9 rounded-full px-4"
                    onClick={() => launch(tile)}
                  >
                    Open
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      </section>
    </div>
  )
}
