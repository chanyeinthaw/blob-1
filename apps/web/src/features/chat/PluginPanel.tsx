import type { AgentPlugin, PluginStatus } from '@blob-1/contracts'
import { useAtomRefresh, useAtomValue } from '@effect/atom-react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { Predicate, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { PanelRight, Plug, Plus, X } from 'lucide-react'
import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import { focusRingClassName } from '~/components/layout/Page.tsx'
import { Button } from '~/components/ui/button.tsx'
import { pluginsAtomFor } from '~/features/settings/settingsState.ts'
import { useChangeRefresh } from '~/lib/useBackgroundRefresh.ts'
import { cn } from '~/lib/utils.ts'

export interface PluginPanelSearch {
  panel?: string
  tab?: string
}

const parseTabs = (panel: string | undefined) => {
  if (panel === undefined) return []
  const seen = new Set<string>()
  const tabs: Array<string> = []
  for (const part of panel.split(',')) {
    const name = part.trim()
    if (seen.has(name)) continue
    seen.add(name)
    tabs.push(name)
  }
  return tabs
}

export function usePluginPanelState(agentId: string) {
  const search = useSearch({ from: '/agents/$agentId' })
  const navigate = useNavigate()
  const open = search.panel !== undefined
  const tabs = useMemo(() => parseTabs(search.panel), [search.panel])
  const activeTab = search.tab !== undefined && tabs.includes(search.tab) ? search.tab : tabs.at(-1)

  const writePanel = useCallback(
    (nextOpen: boolean, nextTabs: ReadonlyArray<string>, nextActive: string | undefined) => {
      const nextSearch: PluginPanelSearch = {}
      if (nextOpen) {
        nextSearch.panel = nextTabs.join(',')
        if (nextActive !== undefined && nextTabs.includes(nextActive)) nextSearch.tab = nextActive
      }
      void navigate({
        to: '/agents/$agentId',
        params: { agentId },
        search: nextSearch,
        replace: true,
      })
    },
    [agentId, navigate],
  )

  const togglePanel = useCallback(() => {
    writePanel(!open, tabs, activeTab)
  }, [activeTab, open, tabs, writePanel])

  const closePanel = useCallback(() => {
    writePanel(false, [], undefined)
  }, [writePanel])

  const openPlugin = useCallback(
    (name: string) => {
      if (activeTab === '' && tabs.includes('')) {
        if (tabs.includes(name)) {
          writePanel(
            true,
            tabs.filter(tab => tab !== ''),
            name,
          )
        } else {
          writePanel(
            true,
            tabs.map(tab => (tab === '' ? name : tab)),
            name,
          )
        }
        return
      }
      writePanel(true, tabs.includes(name) ? tabs : [...tabs, name], name)
    },
    [activeTab, tabs, writePanel],
  )

  const openPicker = useCallback(() => {
    if (tabs.includes('')) {
      writePanel(true, tabs, '')
    } else {
      writePanel(true, [...tabs, ''], '')
    }
  }, [tabs, writePanel])

  const selectTab = useCallback(
    (name: string) => {
      if (tabs.includes(name)) writePanel(true, tabs, name)
    },
    [tabs, writePanel],
  )

  const closeTab = useCallback(
    (name: string) => {
      const nextTabs = tabs.filter(tab => tab !== name)
      const nextActive =
        activeTab === name
          ? nextTabs.at(-1)
          : activeTab !== undefined && nextTabs.includes(activeTab)
            ? activeTab
            : nextTabs.at(-1)
      writePanel(true, nextTabs, nextActive)
    },
    [activeTab, tabs, writePanel],
  )

  return useMemo(
    () => ({
      open,
      tabs,
      activeTab,
      writePanel,
      togglePanel,
      closePanel,
      openPlugin,
      openPicker,
      selectTab,
      closeTab,
    }),
    [
      activeTab,
      closePanel,
      closeTab,
      open,
      openPicker,
      openPlugin,
      selectTab,
      tabs,
      togglePanel,
      writePanel,
    ],
  )
}

export function PluginPanelToggle(props: {
  readonly panel: ReturnType<typeof usePluginPanelState>
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={props.panel.open ? 'Close plugin panel' : 'Open plugin panel'}
      aria-expanded={props.panel.open}
      onClick={props.panel.togglePanel}
      className={cn(
        'pointer-events-auto size-9 rounded-lg md:size-8',
        props.panel.open
          ? 'bg-accent text-foreground hover:bg-accent'
          : 'text-muted-foreground hover:text-foreground',
      )}
    >
      <PanelRight />
    </Button>
  )
}

const statusLabels = {
  running: 'Running',
  starting: 'Starting',
  stopped: 'Stopped',
  error: 'Error',
} satisfies Record<PluginStatus, string>

export const pluginPanelCardClassName =
  'bg-background md:overflow-hidden md:rounded-2xl md:shadow-[0_1px_4px_rgb(0_0_0/0.06),0_8px_28px_rgb(0_0_0/0.10)]'

const PANEL_WIDTH_KEY = 'blob-1:plugin-panel-width'
const clampWidth = (value: number) => Math.min(720, Math.max(320, value))

const readStoredWidth = () => {
  try {
    const raw = window.localStorage.getItem(PANEL_WIDTH_KEY)
    const parsed = raw === null ? Number.NaN : Number.parseFloat(raw)
    return Number.isFinite(parsed) ? clampWidth(parsed) : 440
  } catch {
    return 440
  }
}

function usePanelWidth() {
  const [width, setWidth] = useState(readStoredWidth)
  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault()
      const startX = event.clientX
      const startWidth = width
      let current = startWidth
      const onMove = (move: globalThis.PointerEvent) => {
        current = clampWidth(startWidth + (startX - move.clientX))
        setWidth(current)
      }
      const onUp = () => {
        window.removeEventListener('pointermove', onMove)
        try {
          window.localStorage.setItem(PANEL_WIDTH_KEY, String(current))
        } catch {}
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp, { once: true })
    },
    [width],
  )
  return useMemo(() => ({ width, onPointerDown }), [onPointerDown, width])
}

interface PluginPanelProps {
  readonly agentId: string
  readonly panel: ReturnType<typeof usePluginPanelState>
}

export function PluginPanel(props: PluginPanelProps) {
  const atom = pluginsAtomFor(props.agentId)
  const result = useAtomValue(atom)
  const refresh = useAtomRefresh(atom)
  useChangeRefresh('plugins', refresh)
  const loaded = AsyncResult.isSuccess(result)
  const plugins = AsyncResult.getOrElse(result, () => [])
  const enabledPlugins = useMemo(() => plugins.filter(plugin => plugin.enabled), [plugins])
  const viewPlugins = useMemo(
    () => enabledPlugins.filter(plugin => plugin.ui !== null),
    [enabledPlugins],
  )
  const byName = useMemo(
    () => new Map(viewPlugins.map(plugin => [plugin.name, plugin])),
    [viewPlugins],
  )
  const panel = props.panel
  const panelTabs = panel.tabs
  const activeName = panel.activeTab
  const { width, onPointerDown } = usePanelWidth()

  useEffect(() => {
    if (!loaded || !panel.open) return
    const valid = panelTabs.filter(name => name === '' || byName.has(name))
    if (valid.length === panelTabs.length) return
    const nextActive =
      activeName !== undefined && valid.includes(activeName) ? activeName : valid.at(-1)
    panel.writePanel(true, valid, nextActive)
  }, [activeName, byName, loaded, panel, panelTabs])

  const openPlugins = useMemo(
    () =>
      panelTabs.flatMap(name => {
        if (name === '') return []
        const plugin = byName.get(name)
        return plugin === undefined ? [] : [plugin]
      }),
    [byName, panelTabs],
  )
  const [activated, setActivated] = useState<ReadonlyArray<string>>(() =>
    activeName === undefined || activeName === '' ? [] : [activeName],
  )
  useEffect(() => {
    if (activeName === undefined || activeName === '') return
    if (!openPlugins.some(plugin => plugin.name === activeName)) return
    // oxlint-disable-next-line react/set-state-in-effect -- URL navigation is the external activation signal for lazily mounted plugin tabs
    setActivated(current => (current.includes(activeName) ? current : [...current, activeName]))
  }, [activeName, openPlugins])

  const showPicker = activeName === undefined || activeName === ''

  return (
    <aside
      aria-label="Plugin views"
      style={{ width }}
      className={cn(
        pluginPanelCardClassName,
        'absolute inset-0 z-30 flex min-h-0 flex-col max-md:w-auto! md:relative md:z-auto md:flex-none',
      )}
    >
      <hr
        aria-orientation="vertical"
        aria-label="Resize plugin panel"
        onPointerDown={onPointerDown}
        className="absolute inset-y-0 left-0 z-20 box-content hidden h-auto w-px cursor-col-resize touch-none select-none border-none bg-transparent bg-clip-content px-[3.5px] transition-colors duration-150 hover:bg-border active:bg-ring/60 md:block"
      />
      <div className="flex h-11 shrink-0 items-center gap-1 pr-1.5 pl-2">
        <div className="scrollbar-hide flex min-w-0 flex-1 items-center overflow-x-auto">
          <div className="flex items-center gap-0.5 rounded-full bg-accent p-0.75">
            <button
              type="button"
              aria-label="New tab"
              onClick={panel.openPicker}
              className={cn(
                'grid size-6 shrink-0 cursor-pointer place-items-center rounded-full text-muted-foreground transition-colors hover:text-foreground',
                focusRingClassName,
              )}
            >
              <Plus className="size-3.5" />
            </button>
            {panelTabs.map(tab => {
              const plugin = tab === '' ? undefined : byName.get(tab)
              if (tab !== '' && plugin === undefined) return null
              return (
                <PanelTab
                  key={tab === '' ? 'picker' : tab}
                  label={tab === '' ? 'New tab' : tab}
                  icon={tab !== ''}
                  active={activeName === tab}
                  onSelect={() => panel.selectTab(tab)}
                  onClose={() => panel.closeTab(tab)}
                />
              )
            })}
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Close plugin panel"
          onClick={panel.closePanel}
          className="shrink-0 text-muted-foreground hover:text-foreground"
        >
          <X />
        </Button>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        {showPicker ? (
          <PluginPicker loaded={loaded} plugins={enabledPlugins} onOpen={panel.openPlugin} />
        ) : null}
        {openPlugins.map(plugin => (
          <div
            key={`${plugin.name}:${plugin.ui ?? 'none'}`}
            hidden={activeName !== plugin.name}
            className="absolute inset-0"
          >
            {activated.includes(plugin.name) ? (
              plugin.status === 'running' && plugin.ui !== null ? (
                <MountedPlugin key={plugin.ui ?? 'none'} agentId={props.agentId} plugin={plugin} />
              ) : (
                <PluginUnavailable plugin={plugin} />
              )
            ) : null}
          </div>
        ))}
      </div>
    </aside>
  )
}

function PanelTab(props: {
  readonly label: string
  readonly icon: boolean
  readonly active: boolean
  readonly onSelect: () => void
  readonly onClose: () => void
}) {
  return (
    <div
      data-active={props.active}
      className={cn(
        'group/tab flex h-7 max-w-44 shrink-0 cursor-pointer items-center gap-1 rounded-full pr-3 pl-2 text-xs',
        props.active
          ? 'bg-background text-foreground shadow-xs ring-1 ring-foreground/5'
          : 'text-muted-foreground hover:text-foreground',
      )}
    >
      <button
        type="button"
        aria-label={`Close ${props.label}`}
        onClick={props.onClose}
        className={cn(
          'relative flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm hover:bg-muted',
          focusRingClassName,
        )}
      >
        <span className="relative flex size-3 items-center justify-center group-hover/tab:hidden group-focus-visible:hidden">
          {props.icon ? <Plug className="size-3" /> : null}
        </span>
        <X className="hidden size-3 group-hover/tab:block group-focus-visible:block" />
      </button>
      <button
        type="button"
        onClick={props.onSelect}
        onMouseDown={event => {
          if (event.button === 1) event.preventDefault()
        }}
        onAuxClick={event => {
          if (event.button === 1) props.onClose()
        }}
        className={cn('min-w-0 cursor-pointer', focusRingClassName)}
      >
        <span className="block truncate">{props.label}</span>
      </button>
    </div>
  )
}

const pickerShortcuts = (plugins: ReadonlyArray<AgentPlugin>) => {
  const used = new Set<string>()
  const map = new Map<string, string>()
  for (const plugin of plugins) {
    for (const char of plugin.name.toLowerCase()) {
      if (/[a-z0-9]/.test(char) && !used.has(char)) {
        used.add(char)
        map.set(plugin.name, char)
        break
      }
    }
  }
  return map
}

function PluginPicker(props: {
  readonly loaded: boolean
  readonly plugins: ReadonlyArray<AgentPlugin>
  readonly onOpen: (name: string) => void
}) {
  const shortcuts = useMemo(() => pickerShortcuts(props.plugins), [props.plugins])
  const rows = useMemo(
    () =>
      props.plugins.map(plugin => ({
        name: plugin.name,
        shortcut: shortcuts.get(plugin.name),
        enabled: plugin.ui !== null && plugin.status === 'running',
      })),
    [props.plugins, shortcuts],
  )
  const { onOpen } = props
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target
      if (
        target instanceof Element &&
        target.closest(
          'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
        ) !== null
      )
        return
      const key = event.key.toLowerCase()
      const row = rows.find(entry => entry.enabled && entry.shortcut === key)
      if (row === undefined) return
      event.preventDefault()
      event.stopPropagation()
      onOpen(row.name)
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [onOpen, rows])

  return (
    <div className="absolute inset-0 z-10 flex items-center justify-center overflow-y-auto bg-background px-6 [scrollbar-gutter:stable_both-edges]">
      <div className="w-full max-w-xs py-6">
        <h3 className="mb-3 text-center text-sm font-medium text-foreground">Open a plugin</h3>
        <div className="flex flex-col gap-0.5">
          {rows.map(row =>
            row.enabled ? (
              <button
                key={row.name}
                type="button"
                onClick={() => props.onOpen(row.name)}
                className={cn(
                  'flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-sm transition-colors hover:bg-accent/60',
                  focusRingClassName,
                )}
              >
                <Plug className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{row.name}</span>
                {row.shortcut === undefined ? null : (
                  <kbd className="pointer-events-none inline-flex h-5 min-w-5 items-center justify-center rounded bg-foreground/[0.07] px-1 font-sans text-xs font-medium text-muted-foreground uppercase">
                    {row.shortcut}
                  </kbd>
                )}
              </button>
            ) : (
              <div
                key={row.name}
                aria-disabled="true"
                className="flex h-8 w-full cursor-default items-center gap-2.5 rounded-lg px-2.5 text-left text-sm opacity-50"
              >
                <Plug className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{row.name}</span>
                {row.shortcut === undefined ? null : (
                  <kbd className="pointer-events-none inline-flex h-5 min-w-5 items-center justify-center rounded bg-foreground/[0.07] px-1 font-sans text-xs font-medium text-muted-foreground uppercase">
                    {row.shortcut}
                  </kbd>
                )}
              </div>
            ),
          )}
        </div>
      </div>
    </div>
  )
}

function PluginUnavailable(props: { readonly plugin: AgentPlugin }) {
  return (
    <div className="flex h-full items-start p-4">
      <p
        role={props.plugin.status === 'error' ? 'alert' : 'status'}
        className={cn(
          'break-words text-sm [overflow-wrap:anywhere]',
          props.plugin.status === 'error' ? 'text-destructive' : 'text-muted-foreground',
        )}
      >
        {props.plugin.error ?? statusLabels[props.plugin.status]}
      </p>
    </div>
  )
}

interface PluginUiContext {
  readonly agentId: string
  readonly plugin: string
  readonly fetch: (path: string, init?: RequestInit) => Promise<Response>
  readonly theme: 'light' | 'dark'
}

type PluginMount = (
  root: HTMLElement | ShadowRoot,
  ctx: PluginUiContext,
) => (() => void) | Promise<() => void>

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Schema.declare validates unknown module exports at the runtime boundary
const isPluginMount = (value: unknown): value is PluginMount => Predicate.isFunction(value)
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Schema.declare validates unknown cleanup results at the runtime boundary
const isPluginCleanup = (value: unknown): value is () => void => Predicate.isFunction(value)
const decodePluginModule = Schema.decodeUnknownSync(
  Schema.Struct({ mount: Schema.declare(isPluginMount) }),
)
const decodePluginCleanup = Schema.decodeUnknownSync(Schema.declare(isPluginCleanup))

const importPlugin = async (specifier: string) =>
  decodePluginModule(
    // oxlint-disable-next-line anti-slop/no-code-comments -- Vite requires this directive for external runtime module imports
    await import(/* @vite-ignore */ specifier),
  )

const errorMessage = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

const errorDetail = (cause: unknown, fallback: string) => {
  if (cause instanceof Error) return `${cause.message}\n${cause.stack ?? ''}\n${fallback}`
  return `${String(cause)}\n${fallback}`
}

function MountedPlugin(props: { readonly agentId: string; readonly plugin: AgentPlugin }) {
  const [attempt, setAttempt] = useState(0)
  return (
    <MountedPluginAttempt
      key={attempt}
      agentId={props.agentId}
      plugin={props.plugin}
      onRetry={() => setAttempt(current => current + 1)}
    />
  )
}

function MountedPluginAttempt(props: {
  readonly agentId: string
  readonly plugin: AgentPlugin
  readonly onRetry: () => void
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<string | null>(null)
  const ui = props.plugin.ui
  const agentId = props.agentId
  const pluginName = props.plugin.name

  useEffect(() => {
    if (ui === null) return
    const needle = `/x/${pluginName}/`
    const host = hostRef.current
    if (host === null) return
    let cancelled = false
    let failed = false
    let cleanup: (() => void) | undefined
    let cleanupDone = false

    const runCleanup = () => {
      if (cleanup === undefined || cleanupDone) return
      cleanupDone = true
      try {
        cleanup()
      } catch {}
    }

    const fail = (cause: unknown) => {
      if (cancelled || failed) return
      failed = true
      runCleanup()
      host.replaceChildren()
      setError(errorMessage(cause))
    }

    const onWindowError = (event: ErrorEvent) => {
      const detail = errorDetail(event.error, `${event.filename}\n${event.message}`)
      if (detail.includes(needle)) fail(event.error ?? event.message)
    }
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      const detail = errorDetail(event.reason, '')
      if (detail.includes(needle)) fail(event.reason)
    }
    window.addEventListener('error', onWindowError)
    window.addEventListener('unhandledrejection', onUnhandledRejection)

    const run = async () => {
      try {
        host.replaceChildren()
        const frame = document.createElement('div')
        frame.style.cssText = 'height:100%;min-height:0;'
        host.append(frame)
        const shadow = frame.attachShadow({ mode: 'open' })
        const module = await importPlugin(ui)
        const mount = module.mount
        const base = `${window.location.origin}/x/${pluginName}/${agentId}/`
        const ctx: PluginUiContext = {
          agentId,
          plugin: pluginName,
          fetch: (path, init) =>
            window.fetch(new URL(path, base), { ...init, credentials: 'same-origin' }),
          theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
        }
        const result = decodePluginCleanup(await mount(shadow, ctx))
        if (cancelled || failed) {
          try {
            result()
          } catch {}
          return
        }
        cleanup = result
      } catch (cause) {
        fail(cause)
      }
    }
    void run()

    return () => {
      cancelled = true
      window.removeEventListener('error', onWindowError)
      window.removeEventListener('unhandledrejection', onUnhandledRejection)
      runCleanup()
      host.replaceChildren()
    }
  }, [agentId, pluginName, ui])

  return (
    <div className="relative h-full min-h-0">
      <div ref={hostRef} className={cn('h-full min-h-0', error !== null && 'hidden')} />
      {error === null ? null : (
        <div className="absolute inset-0 overflow-y-auto p-4">
          <div className="flex flex-col items-start gap-3">
            <p
              role="alert"
              className="break-words text-sm text-destructive [overflow-wrap:anywhere]"
            >
              {error}
            </p>
            <Button type="button" variant="outline" size="sm" onClick={props.onRetry}>
              Retry
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
