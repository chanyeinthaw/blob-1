const splitPath = (path: string) => {
  if (!path.startsWith('/')) return undefined
  if (path === '/') return []
  return path.slice(1).split('/')
}

const lengthMatches = (patternCount: number, pathCount: number, rest: boolean) =>
  rest ? pathCount >= patternCount - 1 : pathCount === patternCount

const matchFixedSegment = (
  patternSegment: string,
  pathSegment: string | undefined,
  params: Record<string, string>,
) => {
  if (pathSegment === undefined) return false
  if (!patternSegment.startsWith(':') || patternSegment.length === 1) {
    return patternSegment === pathSegment
  }
  if (pathSegment.length === 0) return false
  params[patternSegment.slice(1)] = pathSegment
  return true
}

export const matchHttpRoutePath = (pattern: string, path: string) => {
  const patternSegments = splitPath(pattern)
  const pathSegments = splitPath(path)
  if (patternSegments === undefined || pathSegments === undefined) return undefined

  const rest = patternSegments.at(-1) === '*'
  const fixedLength = rest ? patternSegments.length - 1 : patternSegments.length
  if (!lengthMatches(patternSegments.length, pathSegments.length, rest)) return undefined

  const params: Record<string, string> = {}
  for (const [index, patternSegment] of patternSegments.slice(0, fixedLength).entries()) {
    if (!matchFixedSegment(patternSegment, pathSegments[index], params)) return undefined
  }
  if (rest) params['*'] = pathSegments.slice(fixedLength).join('/')
  return params
}
