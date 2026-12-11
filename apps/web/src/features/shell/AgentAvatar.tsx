import { cn } from '~/lib/utils.ts'

const hues = [210, 165, 32, 280, 340, 120]

const hash = (value: string) => {
  let out = 0
  for (const char of value) out = (out * 31 + char.charCodeAt(0)) >>> 0
  return out
}

interface AgentAvatarProps {
  readonly id: string
  readonly name: string
  readonly className?: string
}

export function AgentAvatar(props: AgentAvatarProps) {
  const hue = hues[hash(props.id) % hues.length]
  const initial = props.name.trim().at(0)?.toUpperCase() ?? props.id.at(0)?.toUpperCase() ?? '?'
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid size-9 place-items-center rounded-xl text-sm font-semibold',
        props.className,
      )}
      style={{
        backgroundColor: `hsl(${hue} 62% 90%)`,
        color: `hsl(${hue} 48% 28%)`,
      }}
    >
      {initial}
    </span>
  )
}
