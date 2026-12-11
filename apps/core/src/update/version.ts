export type Channel = 'latest' | 'stable'

type Pre =
  | { readonly type: 'num'; readonly value: number }
  | { readonly type: 'text'; readonly value: string }

const comparePre = (a: Pre, b: Pre) => {
  if (a.type === 'num' && b.type === 'num') return a.value - b.value
  if (a.type === 'num') return -1
  if (b.type === 'num') return 1
  return a.value < b.value ? -1 : a.value > b.value ? 1 : 0
}

export interface Version {
  readonly raw: string
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly pre: ReadonlyArray<Pre>
  readonly latestChannel: boolean
}

const invalid = (raw: string) => new Error(`invalid version '${raw}'`)

// Strict SemVer `X.Y.Z` with an optional `-a.b.c` prerelease, validated as a
// single safe path component so versions can name directories.
export const parseVersion = (input: string): Version => {
  const raw = input.startsWith('v') ? input.slice(1) : input
  const error = invalid(raw)
  if (
    raw.length === 0 ||
    raw === '.' ||
    raw === '..' ||
    raw.startsWith('.') ||
    raw.includes('..') ||
    !/^[0-9A-Za-z.-]+$/.test(raw)
  ) {
    throw error
  }
  const dash = raw.indexOf('-')
  const core = dash < 0 ? raw : raw.slice(0, dash)
  const preText = dash < 0 ? '' : raw.slice(dash + 1)
  if (dash >= 0 && preText.length === 0) throw error
  const parts = core.split('.')
  if (parts.length !== 3) throw error
  const parseCore = (part: string) => {
    if (part.length > 1 && part.startsWith('0')) throw error
    if (!/^[0-9]+$/.test(part)) throw error
    return Number(part)
  }
  const [major, minor, patch] = parts.map(parseCore) as [number, number, number]
  const pre: Array<Pre> = []
  let latestChannel = false
  if (preText.length > 0) {
    const ids = preText.split('.')
    latestChannel =
      ids.length === 3 &&
      ids[0] === 'latest' &&
      /^\d{8}$/.test(ids[1] ?? '') &&
      /^\d{4}$/.test(ids[2] ?? '')
    for (const id of ids) {
      if (id.length === 0 || !/^[0-9A-Za-z-]+$/.test(id)) throw error
      pre.push(
        /^[0-9]+$/.test(id) ? { type: 'num', value: Number(id) } : { type: 'text', value: id },
      )
    }
  }
  return { raw, major, minor, patch, pre, latestChannel }
}

export const compareVersions = (a: Version, b: Version) => {
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  if (a.patch !== b.patch) return a.patch - b.patch
  if (a.pre.length === 0 && b.pre.length === 0) return 0
  if (a.pre.length === 0) return 1
  if (b.pre.length === 0) return -1
  for (let index = 0; index < Math.min(a.pre.length, b.pre.length); index += 1) {
    const order = comparePre(a.pre[index] as Pre, b.pre[index] as Pre)
    if (order !== 0) return order
  }
  return a.pre.length - b.pre.length
}

export const channelMatches = (channel: Channel, version: Version) =>
  channel === 'stable' ? version.pre.length === 0 : version.latestChannel

// The `0.0.0` workspace version and the `0.0.0-dev` build default may move
// anywhere; anything else needs an explicit downgrade flag.
export const isDevVersion = (version: Version) =>
  version.major === 0 &&
  version.minor === 0 &&
  version.patch === 0 &&
  (version.pre.length === 0 ||
    (version.pre.length === 1 && version.pre[0]?.type === 'text' && version.pre[0].value === 'dev'))

export const upgradeAllowed = (current: Version, target: Version, allowDowngrade: boolean) =>
  allowDowngrade || compareVersions(target, current) > 0 || isDevVersion(current)

export const tryParseVersion = (input: string) => {
  try {
    return parseVersion(input)
  } catch {
    return undefined
  }
}
