import { request } from '@blob-1/client/api'
import { Atom } from 'effect/reactivity'

import { AppRuntime } from '~/lib/runtime'

/** Loads and caches the MCP server list across tab switches. */
export const mcpPageAtom = AppRuntime.atom(request('mcp.list', {})).pipe(Atom.keepAlive)
