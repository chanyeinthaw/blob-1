import type { Surface } from '@blob-1/contracts'
import { Blocks } from 'lucide-react'
import { cn } from '~/lib/utils'
import { surfaceInfo } from './workspaceState'

const colors = {
  Launchpad: 'bg-zinc-800',
  ModelCatalog: 'bg-violet-600',
  ModelRoles: 'bg-violet-600',
  Providers: 'bg-sky-600',
  Schedules: 'bg-rose-500',
  Skills: 'bg-amber-500',
  Extensions: 'bg-emerald-600',
  Secrets: 'bg-orange-600',
  MCP: 'bg-cyan-600',
  Backups: 'bg-teal-600',
  General: 'bg-slate-600',
  MiniApp: 'bg-indigo-600',
  OpenUI: 'bg-indigo-600',
} satisfies Record<Surface['component'], string>

interface AppIconProps {
  readonly ui: Surface
  readonly icon?: string | undefined
  readonly iconBackground?: string | undefined
  readonly size?: 'sm' | 'md'
}

export function AppIcon({ ui, icon, iconBackground, size = 'md' }: AppIconProps) {
  const backend = ui.component === 'Extensions' && !!ui.extension
  const Icon = backend ? Blocks : surfaceInfo(ui).Icon
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid shrink-0 place-items-center overflow-hidden text-white ring-1 ring-black/5 ring-inset',
        backend ? 'bg-zinc-600' : colors[ui.component],
        size === 'sm' ? 'size-6 rounded-[7px]' : 'size-14 rounded-[17px] shadow-md',
      )}
      style={{ backgroundColor: iconBackground }}
    >
      {icon ? (
        <img
          src={icon}
          alt=""
          className={cn('object-contain', iconBackground ? 'size-3/4' : 'size-full')}
        />
      ) : (
        <Icon className={size === 'sm' ? 'size-3.5' : 'size-7'} strokeWidth={1.8} />
      )}
    </span>
  )
}
